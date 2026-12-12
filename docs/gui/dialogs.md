---
layout: default
title: Dialog and overlay contracts
status: living
summary: Base and shared focus, size tiers, modifier classes, scrollers, focus and stacking, the review checklist, size morph, shared-element transitions, floating-layer positioning, motion ladder, scrim, tiers and material.
scope:
  - apps/desktop/src/components
  - packages/client-core/src/components
  - apps/desktop/src/lib
  - apps/desktop/src/styles
---

# Dialog and overlay contracts

English | [中文](dialogs.zh-CN.md)

> This file owns every Dialog, Panel, Popover, Sheet, Menu, Modal and Overlay: how it sizes, scrolls, holds focus, claims the keyboard, stacks, and moves. The shell's general motion language is `docs/gui/design.md`; the component catalog is `docs/gui/components.md`. When this file and the code disagree, the code wins — it records the constraints the implementation actually enforces.

## Base and shared focus

| Layer | Entry point | When to use |
| --- | --- | --- |
| Modal dialog | `DialogFrame`; `ConfirmDialog` for destructive/ordinary confirms in client-core | The user must deal with it before continuing: settings, confirmations, shortcut reference |
| Non-modal float | `ContextMenu` / `MenuPopup` / `AskPopover` | Menus and bubbles anchored to an element |
| Embedded panel | The existing containers in the right panel and bottom dock (`gui-surface-tabpanel` family) | A persistent region that coexists with the main content |

Behaviour `DialogFrame` already provides and that **must not be reimplemented**:

- **Two-phase enter/exit**: the first frame is opacity 0 with no animation class, so the frosted backdrop composites first and there is no "transparent → glass" flash; then `--entered` runs the scale-and-fade. After `open` flips false the component stays mounted until the exit animation finishes.
- **Persistent mounting**: the host renders it unconditionally and drives it with `open`. **Never mount conditionally** — `{open && <DialogFrame/>}` loses the exit animation.
- **Keyboard ownership**: only the shared stack top handles Escape; an ordinary confirm allows Enter, a destructive one forbids Enter-submit. No key may leak to the composer behind it.
- **Focus**: the shared `useModalFocus` moves focus on open (first focusable element, otherwise the dialog itself) and returns it to a still-connected opener when the top closes; Tab / Shift+Tab cycle only at the top.
- **`label` is required**: it is the accessible name for `role="dialog"`.

Other private modals, drawers and sheets are not forced onto `DialogFrame`, but they must reuse `useModalFocus` / `isTopModal` and must not build a parallel focus stack.

## Size tiers

`.gui-dialog`'s default is a **600×420 settings box**. That is the base class, not a dialog's default size — putting a two-column shortcut table in it crushes the content.

| Tier | Radius | Size | Applies to |
| --- | --- | --- | --- |
| compact | `--radius-xl` | `width: auto; max-width: 380px`, auto height, 22×24 padding | confirm / prompt / update-decision cards (`gui-dialog--confirm`, `--prompt`) |
| standard | `--radius-2xl` | `min(600px, 90vw)` × `min(420px, 80vh)` | single-column form dialogs, settings panels |
| wide | `--radius-2xl` | `min(1040px, 94vw)`, height `auto` with `min-height: min(58vh, 620px)` | multi-group lists and reference panels that need a scroller (`.gui-dialog--shortcuts`), and content-defined widths — SaveImage 760px, palette 620px, connect wizard, skill drawer 480px |
| tall form | `--radius-2xl` | `min(440px, 100vw − 48px)`, height `auto` capped at `min(960px, 100vh − 64px)`, content padding `--gui-space-5/6/4` | single-column identity/settings forms that outgrow 420px (bot settings, `.gui-dialog--bot-settings`) |
| full-screen panel | `--radius-2xl` | capped at `min(88vh, 880px)` | settings centre, extensions centre |
| tour | `--radius-2xl` | one centred float with ≥80px glass margin on all four sides; each card sets its own reading width — Onboarding `min(1000px, vw−160)` × `min(620px, vh−160)`, Announcement `min(680px, vw−160)` × `min(560px, vh−160)`, Reward `min(520px, vw−120)` × auto | Onboarding / Announcement / Reward |

**A dialog's height is grown by its content, not by a fixed value.** Give `min-height` only when the content may exceed the viewport, and increase the line spacing to fill it at the same time — `min-height` alone leaves a block of dead space unrelated to the content.

**The gap between the scroller and the content must exceed the gap inside a group.** Otherwise several groups read as one long list.

**Form-dialog spacing is tokenised**: padding/gap read `--gui-space-*` (tokens.css, 4px steps; tall-form tier space-5/6/4). `.gui-dialog` itself carries no padding — a dialog that declares none sits flush at the glass.

### Confirmations: the title states the action, the explanation goes in the body

`confirm(message)`'s `message` is a **title**: one line saying what this operation will do ("Revert this turn?", "Delete 3 sessions?"). When the consequences, a constraint or quoted text need explaining, put it in the third argument's `body`; the body is paragraph-split on blank lines and carries `--ui-font-size-sm` and `--color-text-muted`.

- Do not stuff the explanation into the title: `.gui-dialog--confirm h3` is a 17px/600 heading step, so a paragraph set there is typeset as a heading (user report: the revert dialog read as one block of bold body text).
- Do not repeat in the body the quoted text the title already cites.
- When the body is too tall `.gui-dialog-body` scrolls itself (`max-height: min(46vh, 320px)`); the dialog does not grow with it and the buttons stay visible.

## Modifier classes must be written as `.gui-dialog` + the modifier

This is the most important rule in this file, because its failure is silent.

`gui.css`'s `@import` order is fixed: `gui-chrome.css` comes **before** `gui-composer.css`, and `.gui-dialog` is defined in `gui-composer.css`. At equal specificity **the later stylesheet wins**, so when a modifier class is written alone and its file loads before the base class, every declaration in it is inert.

```css
/* Wrong: this rule may never have applied, and nothing reports it */
.gui-dialog--shortcuts {
  width: min(1040px, 94vw);
}

/* Right: wins on specificity, independent of import order */
.gui-dialog.gui-dialog--shortcuts {
  width: min(1040px, 94vw);
}
```

**Rule: a new modifier is always written `.gui-dialog.<modifier>`.** The modifiers already inside `gui-composer.css` and positioned after `.gui-dialog` (`--confirm`, `--prompt`, `--pending`, `--entered`, `--closing`) are legacy exceptions; do not copy them.

Supporting check: the `css-structure` guard in `bun run check:tools` only checks bracket balance, **not shadowing**. Shadowing depends on this convention plus review.

## Scrollers and edge feathering

A scrollable list hard-clipped on a rounded border reads as a rendering fault.

- The scroll container needs `min-height: 0` and `overflow-y: auto`, and must take the remaining space in the flex chain (`flex: 1 1 auto`).
- **A dialog's primary action lives outside the scroller.** A dialog whose content may exceed `max-height` is three parts: a fixed title, exactly one scroll container, and a footer carrying the one decisive action for the current state. Leaving the button at the end of the scrolled content hides it in a small window.
- **`DialogFrame`'s `.gui-dialog-morph` is block-level by default.** A block wrapper silently defeats the body's `flex: 1 1 auto`, so the content is clipped at `max-height` instead of scrolling; a dialog that needs to scroll must continue that layer as a flex column itself (`display: flex; flex-direction: column; min-height: 0; overflow: hidden`) and then let the scroll container declare `flex: 1 1 auto; min-height: 0`. See `.gui-collab-dialog`.
- **Do not write a fixed `mask` feather.** When the content fits, a fixed mask fades the first and last line too, which is wrong. The correct shape is for the component to set `data-scrolled-top` / `data-scrolled-bottom` from the live scroll position, with CSS fading only the covered side.
- Reference implementation: `.gui-shortcuts-grid` plus `ShortcutsDialog`'s `measure()`.
- **Do not express row spacing with a Tailwind utility such as `gap-N`.** The generated `tailwind.out.css` is content-scanned and contains only the utilities it found; an arbitrary `gap-8` neither errors nor applies. Spacing goes into the owning CSS rule.

## Focus and stacking

- **Nested modals may coexist.** `useModalFocus` stacks in activation order; only the top — the one `isTopModal` matches — handles Tab / Shift+Tab and Escape, while lower layers stay open and ignore those keys.
- Closing the top returns focus when the opener is still connected; when the opener is gone it neither throws nor forces a new focus target. Closing a lower layer, or any component unmounting, must never steal focus from the remaining top.
- `CommandPalette` keeps its own input focus, arrow-key navigation and Escape handling and is not part of the shared stack; do not assume every element with `role="dialog"` joins it automatically.
- Focusable elements inside a float must be reachable by Tab; non-focusable decorative elements carry `aria-hidden`.
- Anywhere `Enter` is ambiguous (sending a message, submitting a form), declare the owner explicitly inside the float rather than relying on the browser default. An ordinary confirm allows Enter; `destructive: true` forbids Enter-submit, a promise confirm focuses Cancel initially, and Escape is claimed only by the stack top.

## The checklist for a new overlay

After writing an overlay, check each line:

- [ ] `DialogFrame` is mounted unconditionally and driven by `open`; a private host keeps its existing mounting contract but its focus joins the shared stack
- [ ] `label` is passed
- [ ] The size comes from one of the tiers above; the modifier is written `.gui-dialog.<name>`
- [ ] The `@import` order of the modifier's file is confirmed (before `gui-composer.css` means the compound selector is required)
- [ ] If it scrolls: the container has `min-height: 0` + `flex`, and the feather switches on scroll position
- [ ] Nothing depends on a Tailwind utility that is not in the generated output
- [ ] The content amount exceeds the in-group gap
- [ ] Only the stack top handles Escape and Tab, and closing returns focus to a connected opener; a destructive confirm does not submit on Enter
- [ ] The L2/L3 material comes from the six-surface table, and motion-off / reduced-motion disable both entrance and exit
- [ ] `bun run --cwd=apps/desktop check` and that package's tests pass

## Size morph

`DialogFrame` accepts an optional `morphKey`. When it changes (step transition, panel expansion, waiting state becoming a result) the dialog's height runs the shared spring (`HeightMorph`, 0.32s, distance-clamped overshoot) instead of jumping; do not pass it on a fixed-height dialog.

- `morphKey` must name a content identity (a step, an entry id plus its expanded item); never pass a random value that changes on every render.
- The content is clipped during the morph and released by `HeightMorph` once it settles; do not write a second height animation inside the dialog.
- Under reduced motion the height still changes, but without displacement.

### Shared-element transitions (one take)

A dialog with a visible trigger runs the browser's View Transitions: the trigger is given a `view-transition-name` in the old snapshot and the target dialog's class carries the same name (`connector-surface`, `connector-import`, `device-signin`). The browser matches the two rectangles into one group, transitions position and size together and cross-fades the content; each side paints at its own size, so neither is stretched. The curve is HarmonyOS's friction curve `cubic-bezier(0.2, 0, 0.2, 1)` over 280ms: it has weight at the start and the landing, and does not use the linear tail of a sampled spring. The choreography exits fast and enters slightly late — the old snapshot fades out over 120ms accelerating, the new one fades in over 180ms decelerating, delayed by 32ms, so the two never overlap.

- The trigger calls `morphSurfaceFrom(element, name, update)` from `apps/desktop/src/lib/view-transition.ts`; it clears the trigger's temporary name after the update, and first yields the name from any exiting dialog still holding it — when two elements in the old state share a name the browser ignores the group and falls back to a plain fade.
- The target name comes from the dialog's class; do not also write an inline name at the call site.
- During the transition `<html>` carries `gui-view-transition`: the dialog's first-frame transparency and entrance animation are disabled for that window so they do not stack on the browser's geometry animation.
- A dialog opened by a transition plays no entrance animation for the whole open cycle (`gui-dialog--static`): otherwise, when the transition ends and the marker class is removed, the entrance replays from the start, which reads as a flicker.
- Close with `morphSurfaceBack(from, trigger, name, update)`: the surface in the old snapshot yields the name, the target element takes it in the update, and the browser matches the two rectangles in reverse; when the target no longer exists it falls back to the existing exit.
- Wired: connector card ↔ detail dialog, import button ↔ import dialog, device code, plugin-market card ↔ detail dialog (both ways), plugin-market collection card ↔ collection sheet (both ways; the sheet portals to the body — an in-place `fixed` sheet was trapped by the capability pane's filled entrance transform and the glass page card, covering the scroll height instead of the viewport and scrolling with the list — and owns Escape/focus/wheel while open, deferring Escape to a nested host confirm above it), skill card → detail drawer head (expand), board card ↔ focused card (both ways), custom-provider cards ↔ provider dialog (both ways; edit seeds synchronously from the list row and refreshes in the background) and fetch-models button ↔ candidates picker.
- Without the API, with motion off, or under reduced motion it falls back to a plain update and the dialog uses its existing entrance.
- A dialog with no trigger (command palette, opens at startup, raised across pages) does not participate and keeps the default entrance.
- Closing still uses the existing exit animation; a trigger that no longer exists at close does not affect the result.

## Floating-layer positioning

**Single-entry iron rule**: every popup float (menus, dropdowns, context menus, colour pickers, attachment menus) routes through `components/Pop.tsx` → `lib/use-floating-menu.tsx` — the only implementation (portal to the React root, global exclusivity, `gui-menu-in/out` animation). **Hand-written `position: fixed/absolute` popup floats are forbidden.** openchamber uses `@base-ui/react` (a floating-ui popper engine internally); this tree hand-writes the same semantics without the dependency.

- **Collision semantics (flip + shift)**: vertical flips upward when it does not fit below the anchor (or there is more room above); horizontal shifts wholly into the viewport on left/right overflow (clamped to `[8, innerWidth − menuW − 8]`, shift never flips) — a right-aligned menu pins its right edge to the anchor's right edge and nudges right to survive tight spaces rather than being truncated by the window edge.
- **Two-phase measurement**: at first open the menu is not mounted yet, so position is estimated at 260×300 and `offsetWidth/Height` is re-measured once on the mount frame for exact repositioning (`measuredRef` guards loops); a right-aligned menu therefore still lands precisely on the anchor.
- **Vertical flip accounts for height**: `flipUpForBottomOverflow = r.bottom + 6 + menuH > innerHeight − 8` — a tall menu hanging under a low anchor flips up too; bottom overflow is never allowed.
- **Persistent floating cards (not popups)**: fixed corner cards such as the btw ask-card and badge cards must clamp themselves to the viewport (`maxWidth: calc(100vw − 48px)` + `max-height: min(60vh,520px)` + body scrolling); a bare boundary-less fixed card is forbidden.
- **Keyboard**: a floating card or menu must wire its Esc promise (the btw card's "Esc closes" hint ↔ onKeyDown Escape); the hint and the behaviour must not diverge.
- **Four requirements** — every floating layer satisfies all four before merge:
  1. **Dismissable**: outside click and Escape both close it, and Escape must `preventDefault` to claim the key (an unclaimed Escape leaks into the window-level bare-Esc binding and interrupts the running turn).
  2. **Viewport-fitting**: flip/shift/max-height clamp — never off-window, always internal scroll rather than truncation.
  3. **Unclipped**: it escapes every `overflow` / `transform` / `backdrop-filter` ancestor (i.e. it portals) and is never covered by a neighbouring element.
  4. **Wheel ownership**: the floating layer owns the wheel. A scroll container under the pointer scrolls natively and stops at either edge, never forwarding to the background; a wheel over the layer's non-scrolling chrome (search field, header row, padding) drives the first scrollable container inside the layer; a layer with nothing scrollable swallows the wheel, and only a layer that documents the page (`blockPage: false`, quote cards) still forwards. The layer's own scroll container declares `overscroll-behavior: contain`.
- **"Clipped" is this component family's dominant failure, and it is not a styling mistake**: `.gui-right-rail` is a 44px card with `overflow: hidden` (a rounded card must clip, or children spill past its corners), so any `position: absolute` layer drawn inside it is clipped away whole. The cause is not one component's wrong property but the **clipping container + absolutely-positioned child** combination, which must not exist at all. Three hard rules:
  - **The floating shell (`.gui-menu-popup`) owns position** (`position/top/right/z-index/animation`); **the content class owns internal layout only** (`display/gap/min-width/padding`). The shell's inline `position: fixed` is what lifts the layer out of the clipping tree. Precedent in the same family: `.gui-context-menu`, `.gui-select-menu`.
  - **A trigger docked to the window edge must open toward the space it has.** The right-edge rail's layer uses `side: "left"` (`useFloatingMenu`) and flies out leftward. Opening downward gets clamped to a sliver by the viewport shift — a second, independent defect from the clip: fixing the portal alone still leaves it unusable.
  - **A flyout's own menu card is not its room.** `side: "right"` measures against the card that owns the row (`flyoutAnchor`), never the row and never the card's `overflow`. A card clips for its rounded corners but is a portalled layer: counting it as the room clamped every flyout back onto the menu that opened it (`二级菜单遮挡一级菜单`), and a row anchor stops at the card's inner padding. Read the card's LAYOUT box, not `getBoundingClientRect()` — the enter keyframes scale it, so the rect answers mid-animation (188px read as 180.48px) and nothing re-measures afterwards. Flip to the card's left side when the right has no room; only a window too narrow for either side lets a flyout cover its parent.
- **Survey and scope of the hand-written rule**: [ADR 2026-11-29](../adr/2026-11-29-floating-layer-positioning.md) records the reference survey, why positioning reproduces floating-ui's flip/shift/clamp by hand, why drag sorting takes `@dnd-kit` instead, and why no call site carries a `portal` flag.

## Dialog motion and style

### Overlay selection: six surface types

Every overlay is one of six types, and the type decides its material and motion. Inventing a seventh, or re-deriving a material for a type that already has one, is prohibited.

| Type | Layer | Material | Members |
| --- | --- | --- | --- |
| Modal dialog | z-3000 | L3 glass (`--glass-bg-strong` + rims + shadow) | every `DialogFrame` modal, `TaskModal` |
| Command palette | z-4000 | L3 glass, must outrank every modal | `CommandPalette` |
| System block | z-9999 | opaque veil | `GlobalPauseOverlay`, a future forced-update layer |
| Tour / onboarding | z-200, card z-210 | L2 glass with heavy scrim | onboarding family, tour, reward |
| Non-modal floater | z-900 | L2 glass | `UpdateToast`, `ContextMenu`, `Pop` |
| In-content float | ≤120 | legacy, being folded in | legacy container-scoped overlays |

### Enter/exit motion ladder

A surface's entrance and exit come from the shared ladder; a new overlay picks a rung rather than writing its own keyframes. Entrances use `--ease-appear-snappy` and exits `--ease-dismiss`, with `--duration-calm` / `--duration-settle`. The two-phase rule applies to all of them: land with an opacity-0 no-animation class, then flip to `--entered` on the next frame.

### Scrim spec (two tiers only)

Two scrims exist and no others may be invented: the standard modal scrim, and the heavier tour scrim. A scrim always starts below the 48px header, and click-through on it restores what it covers. Floating fixed layers inside the modal (the float scrollbar, tooltips) tier *below* the scrim, or they read as panel content.

### z-index bands

| Band | z | Contents |
| --- | --- | --- |
| In-content floats | ≤120 | legacy container-scoped overlays (no current members) |
| Tour / system overlay | 200 / card 210 | onboarding family, GlobalPause card (GlobalPause backdrop 9999, below) |
| Non-modal floater | 900 | UpdateToast |
| Modal dialogs | **3000** | all DialogFrame modals, TaskModal (migrated from 120) |
| Command palette | **4000** | CommandPalette — must outrank every modal, since it can be summoned from inside one |
| System-level block | **9999** | GlobalPauseOverlay (and a future forced-update layer) |

New dialog-like components land **only** in the 3000/4000/9999 bands; 120/200/210/900 are legacy bands — fold them in when the component is touched. Standing exception: the onboarding family keeps 200 so its internal portal floaters (card 210) can still escape the backdrop — documented at the CSS rule in `gui-widgets.css`.

### Keyboard contract

1. **Only the top shared modal owns the keyboard**: Escape is claimed on `document` in the **capture phase**; lower nested modals stay open but do not handle Tab or Escape.
2. **Focus in/out**: opening moves focus to the first focusable element (prompt dialogs focus the input, destructive confirms focus Cancel); closing the top layer restores a still-connected opener, while closing a lower layer never steals focus.
3. **Ordinary confirm: Enter = confirm, Escape = cancel**; prompt inputs: Enter submits. **Destructive confirmations never confirm on Enter** — Cancel has initial focus and an explicit confirm-button activation is required; Escape still cancels at the stack top.
4. **Forced/system-level overlays swallow Escape**: GlobalPause's Escape = resume (semantically a close); a future forced-update layer ignores Escape and must swallow held Enter/Space.
5. **`DialogFrame` stays mounted and is driven by `open`**; prompt/confirm close defers its promise resolution until the 180ms exit finishes.

### Material and degradation

Dialog, TaskModal, palette and confirmation cards are **L3 overlay**: flat `--glass-bg-strong` fill + border + complete top/bottom rim + `--glass-shadow` (no gradient sheen wash — the diagonal layer was retired; flat fill + rim is the material). Glass belongs to the container; card content stays paper-like. Under reduced transparency the solid surface and the rims survive; under reduced motion both entrance and exit become immediate.

Thickness follows the glass ladder (`docs/gui/components.md` §Glass pane): dialogs frost on the **thick** rung (`--glass-blur-thick`, 14px) and floating menus/popovers on the **regular** rung (8px), so a menu opened from a dialog reads lighter than the modal behind it. Destructive confirms carry `.gui-dialog--danger` — the danger hue mixed into fill and edge at the pane modifiers' shares — so the warning is in the material, not only in the button label.

## Related documents

- `docs/gui/design.md` owns the shell's motion and material language; this file owns the overlay's execution constraints. On a conflict, **this file wins**, because it records what the implementation actually enforces.
- `docs/gui/implementation.md` records the UI verification workflow.
