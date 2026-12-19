---
layout: default
title: Widget card contracts
status: living
summary: Grid, registration, source text, visual rules and the checklist for the registry component layer shared by board cards and inline message widgets.
scope:
  - packages/client-core/src/widgets
  - apps/desktop/src/lib/board-model.ts
  - packages/coding-agent/src/board/catalog.ts
---

# Widget card contracts

English | [中文](widgets.zh-CN.md)

> This is the current specification for `packages/client-core/src/widgets/`, recording the contracts the implementation actually enforces. It covers the registry component layer shared by board cards and inline message widgets.

## The grid: card sizes are computed, not chosen

The board is a free layout, but a landing position must sit on the grid. Every constant lives in `apps/desktop/src/lib/board-model.ts`; **a component must never define its own size constant**.

| Constant | Value | Meaning |
| --- | --- | --- |
| `SNAP` | `8` | Snap step |
| `BASE_W` | `1092` | Board reference width (13 × `SNAP_W` + 12 × `GAP`) |
| `SNAP_W` | `92` | Single column width |
| `SNAP_H` | `44` | Single row height |
| `GAP` | `12` | Gap between cards |
| `MIN_W` | `2 * SNAP_W - GAP` = `172` | Narrowest card |
| `MIN_H` | `2 * SNAP_H - GAP` = `76` | Shortest card |
| `MAX_H` | `33 * SNAP_H - GAP` = `1440` | Tallest card |

**`MIN_W = 2 * SNAP_W - GAP`, not `2 * SNAP_W`.** A card spanning two columns is `2 × 92 − 12` wide, because one `GAP` is subtracted between adjacent columns. Writing `2 * SNAP_W` makes the minimum 12px wider than what actually fits, so a narrow card is clipped horizontally.

Constraints when adding a card component:

- The narrowest readable width is `MIN_W`. If the content does not fit, change the layout; do not breach the floor.
- When content scrolls vertically give `max-height`, never `height` — height is left to the content.
- Use `padding` for inner spacing, and **never `gap` to express spacing between cards** (that belongs to `board-model`'s layout layer).

> Scope: this document describes cards **on the board**. The `widget` tool no longer emits cards — data and structure go through the `ui` block in a reply (see `docs/ui-blocks.md`), and a page goes through `widget`'s HTML face. The card type table `WIDGET_TYPES` therefore serves only the board and the `widget.schema` RPC.

## Registration: a widget appears in three places at once

`WidgetDef`'s fields (`packages/client-core/src/widgets/registry.ts`) are contract, not decoration:

| Field | Required | Contract |
| --- | --- | --- |
| `type` | ✅ | Stable identity. It corresponds one-to-one with the daemon's `WIDGET_TYPES` (`packages/coding-agent/src/board/catalog.ts`, provided through the `visuals` plugin's `tool.ts` after merging with `widgetTypesWith`) |
| `nameKey` / `descKey` | ✅ | i18n keys, **not literal copy**. Adding a widget must update the en-US domain file in the same change |
| `fields` | ✅ | The data-field declaration. The shape must match the daemon's |
| `defaults()` | ✅ | Returns `Record<string, unknown>`. **It must be a function**, not a constant — no caller may receive a mutable shared object |
| `tone` | — | `default` / `dark` / `light` / `blue`. The board allows mixed depths; do not force one surface |
| `Component` | ✅ | Pure presentation plus `update(patch)`. **No network requests, no reading global state** |

### `sendPrompt` is an optional capability, never assumed

`Component` may carry `sendPrompt(text)`, pushing the user's intent back into the conversation. An inline chat widget uses it to hand the result back to the agent; the board has no conversation, so it passes nothing, and **the component must hide the send affordance when `sendPrompt` is absent** — not leave a button that does nothing.

### The parity test is the only guarantee of the three-way sync

`packages/client-core/test/widget-parity.test.ts` asserts four things:

1. Every `type` in the registry exists in the daemon's `WIDGET_TYPES` table
2. `defaults()` matches per type
3. `tone` matches per type
4. `fields` matches per type

**Adding an entry to `registry.ts` without changing the daemon table makes the parity test fail** — deliberately. The order for a new built-in widget is: plugin package's `WIDGET_TYPES` and defaults → registry entry → i18n dictionary → the parity test goes green.

A plugin type registers through `registerWidget` (see `docs/extensions-dev.md` §9.1): the daemon table and the GUI registry are generated from one set of metadata, so a type outside the static `WIDGET_REGISTRY` is legitimate; the parity test asserts that every registered type is in the daemon table, and the daemon table may be larger.

## The source text is one contract

A standalone card (inline chat and the right-panel component preview share `WidgetCard`) carries a "⋯" menu at the right of its head:

| Menu item | Behaviour |
| --- | --- |
| Download locally | Writes the **source** file: the `html` type → `<slug>.html` (opens standalone), any other → `<slug>.json` |
| Download as image | Rasterises to `<slug>.png` at `pixelRatio: 2` |
| Copy code | Copies the same source; the item flips to "Copied" and collapses after 1.2s |
| View code / Show UI | **The card head does not move**; the card body switches between the rendered result and the source text |

**The source has exactly one definition**: `widgetSource` in `widgets/source.ts`. The `html` type returns the generated page's own markup; every other type returns `{ type, title?, data }` as JSON — the payload the `widget` tool received, which can be pasted back into the conversation for the agent to change the card. The viewer, the clipboard and both downloads all read that one value, so the three cannot drift. **When adding an output path, read `widgetSource`; do not assemble a second copy.**

### Capability gate: do not render, rather than a dead button

`ToolRenderHost.saveImage` is provided only by a host that has a rasteriser (the desktop app reuses the html-to-image pipeline). A plain browser host and the HTML-export host do not provide it — there "Download as image" **renders no menu item**. Text download goes through the shared `downloadBlob` in `lib/download.ts` (a blob plus `<a download>`), which every host has.

## Visual rules

These rules apply **inside a widget** and differ from the main interface's accent convention — a card is not a set of buttons.

### Text and grey first

- Interaction emphasis uses `--color-text` plus a grey tint. **Accent blue is not the marker for "interactive"**.
- Grey levels: `--color-text` → `--color-text-muted` → `--color-text-faint`.
- `--color-accent` is used **only** for data visualisation and semantic emphasis: states (`--color-danger` / `--color-ok` / `--color-warning`), priority dots, chart series, tags, category chips, progress fills, avatars.

### No default background

A widget stays `transparent` / `inherit` so the host background shows through. Decorative fills, gradient orbs, bokeh, heavy shadows and glassmorphism are forbidden. Surfaces are separated by a hairline and whitespace, not by a fill.

A card's fill belongs to `tone`: the shell paints `--gui-tone-step` (`gui-tone.css`) and text reads `--gui-tone-label-*`, so a widget draws content only and never paints its own face. **A face with its own lighting is the exception, not the default** (a clock, a vinyl record), and it must pin `--color-text*` at the same time — a literal fill with tone-driven text is light-on-dark in the dark theme and dark-on-light in the light theme, and both mismatches only surface after a theme switch.

Tone inks are fixed per tone and scheme rather than alpha-derived from `--fg`: all four `--gui-tone-label-1..4` steps clear WCAG AA (≥ 4.5:1) on the card step and its derived sunken/hover surfaces across theme presets and accents. `label-4` carries real quiet information (clock state, todo rows, metric ticks, labels), so it is a readable step, not decoration-only. Regression lock: `apps/desktop/test/tone-contrast.test.ts` and the `w577-tone-contrast` probe.

### Accent as a tint, never a solid fill

A state background is a 10–25% tint:

```css
background: color-mix(in srgb, var(--color-danger) 12%, transparent);
```

**A solid fill must never dominate**; coloured gradients are forbidden (when layering is genuinely needed, use a single-hue opacity ladder).

### Chart colour

- sequential by default → categorical as the exception → diverging last
- categorical order `--chart-1` → `--chart-5`, at most five colours; beyond that distinguish by line style
- a comparable series uses a single-hue opacity ladder (100 / 70 / 50 / 40 / 25%)
- positive/negative contrast: blue versus red; a multi-hue spread around a midpoint: red ↔ neutral ↔ blue
- baselines, grids and no-data use the quaternary grey
- **colour-blind safety: green and red never share a chart**. Grey levels must be distinguishable too — add a label or a line style rather than relying on colour alone

### Typography

- 16px base (24px line height); headings 17–20px / 500; secondary 14–15px; metadata 12px; a primary display value 28–42px (≤48px) at weight 500
- **Only two weights, 400 and 500** — 600 and 700 are forbidden because they read as heavy against the host
- **Numbers always use `font-variant-numeric: tabular-nums`**; do not switch to a mono font. Mono is only for code, hashes, logs and raw identifiers, and then small and secondary
- No hard-coded font stacks — everything through variables; `letter-spacing >= 0`
- sentence case; Title Case and all-caps are forbidden; no bold inside a sentence — entities, class names and function names use the code style
- Icons come from an icon library (oc-icons / lucide) tinted with `currentColor`; **an emoji is never a UI icon**; maximum 24px

### Spacing and radius

- Spacing ladder **4 / 8 / 12 / 16 / 20 / 24 / 32** — values like 7px or 13px are forbidden; when something in between is needed, take the smaller rung
- Radius ladder **4 / 6 / 8 / 10 / 12 / full**: 6px chips, 8px icon buttons, 10px list cards and inputs, 12px floats, full for pills and avatars
- **A nested radius is smaller than its parent**: `inner = outer − padding`

### Neutralise native controls

A native control (slider, switch, checkbox, radio, progress) sets `accent-color: var(--color-text)` or a grey — **never the browser's default blue**, unless the control is itself a semantic selector.

A destructive or secondary row action is revealed on hover, using an `opacity` / `visibility` transition rather than `display: none` (so the layout does not jump and the control stays keyboard-reachable). The one exception: a single, plainly destructive primary action (a confirmation dialog's Delete) may stay visible.

### Animation

Only CSS transitions or native JS — **no runtime animation library**. Durations of 60–300ms and always with a purpose; a pointless loop is forbidden. Standard values: height morph 240ms `cubic-bezier(0.22, 1, 0.36, 1)`, fade-in 160ms ease-out.

### No external dependencies

A registry component may use only this project's tokens and components: **no fetch, no CDN, no npm package**. A card must render inside an offline board snapshot.

### The page kit for sandboxed pages

`widget`'s `page` face is not a registry component but self-contained HTML written by the model. The host injects the stylesheet and resolved theme variables from `packages/client-core/src/widgets/page-kit.ts` into the sandbox; the model should start from these classes rather than rewriting borders, headers and focus rings every time:

- `.musepi-table` (wide tables scroll horizontally), `.musepi-num`, `.musepi-badge[data-tone]`, `.musepi-dot`, `.musepi-bar` (`--value` / `--color`), `.musepi-steps`
- Forms: `.musepi-form` / `.musepi-field` / `.musepi-input` / `.musepi-switch` / `.musepi-segmented`
- Choices: `.musepi-options` / `.musepi-option` / `.musepi-button`

Sizes use rem/em: the sandbox root font size comes from the conversation body (`--page-rem`) and follows the interface font-size setting; `html`/`body` must not use `100vh`/`height:100%`, because the host sizes to content. The class list and the stylesheet live in the same file (`PAGE_KIT_CLASSES` / `PAGE_KIT_CSS`), so changing one requires changing the other.

## Board canvas and group glow

- **Canvas adaptation**: `.gui-board-surface`'s layout width is fixed at BASE_W (1092) and fitted to the window with `transform: scale(containerWidth / 1092)`. The effect depends on `activeId`; a home view whose ref is null at mount with `[]` deps leaves the scale stuck at 1 forever, so the 1092 layout overflows and is clipped. `overflow-x: hidden` with `overflow-y: auto` — transforms do not change layout, and a narrow window would otherwise show horizontal-scrollbar artefacts.
- **ChromaGroup glow** (reactbits ChromaGrid parity, `components/ChromaGroup.tsx`): the container's pointermove writes `--cg-x` / `--cg-y` with zero re-render; `.gui-chroma-glow` is pure CSS — three-layer RGB-offset radial gradients, `mix-blend-mode: screen`, a hover fade-in, hidden under `gui-motion-off`. **One shared glow lights every card in the group** (board canvas and model-provider grid). Companion presets and the desktop-pet market **do not** apply it: a whole-background bloom over a dense scrolling small-card grid, with a fixed `inset-0` clipped inside a scroll container, was reverted after user testing.
- **Collection previews are static, concentric card faces**: a preview fits on both axes without enlarging, and inner radii step down from the preview cell's padding. Market, history, music and video faces keep their own dark identity (their gradients are content artwork, not glass material) while sharing the standard flat glass border, shadow and accent ladder — the retired diagonal sheen wash no longer rides them. Live requests, refresh timers, audio analysis and playback belong to the real board, not the collection.

## The checklist for a new widget

- [ ] The daemon's `WIDGET_TYPES` and defaults are updated
- [ ] A `WidgetDef` entry is in `registry.ts`: `type` / `nameKey` / `descKey` / `fields` / `defaults()` / `Component`
- [ ] `defaults()` is a function returning a fresh object
- [ ] The send affordance is hidden when `sendPrompt` is absent
- [ ] Both the zh-CN and en-US i18n domain files carry the keys (the en side must satisfy `Record<ZhKey, string>`)
- [ ] `widget-parity.test.ts` is green
- [ ] Sizes come from the grid constants and are not redefined
- [ ] The content is readable at `MIN_W`
- [ ] The visual rules hold: tokens, tabular-nums, two weights, ladder spacing and radius, neutralised controls, no emoji icons, no external dependencies
- [ ] The card menu reads `widgetSource` and does not assemble a second copy
- [ ] `bun test packages/client-core` and that package's `check` pass

## Related documents

- `docs/gui/dialogs.md` — the card head's "⋯" menu is a floating layer; sizing, portal and Escape ownership follow that document.
- `docs/gui/design.md` — the main interface specification. **The accent convention in the visual rules is the opposite of the main interface, deliberately**: the main interface uses accent to mark interactivity; inside a widget it is not used that way.
