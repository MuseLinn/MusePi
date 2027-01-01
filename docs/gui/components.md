---
layout: default
title: Component catalog
status: living
summary: Index of the reusable GUI components, their ownership, and the token families they consume.
scope:
  - apps/desktop
  - packages/client-core
---

# MusePi component catalog

English | [中文](components.zh-CN.md)

> This is an **index**, not a new contract: each component's rules still live in `docs/gui/design.md` (intent and standards), `docs/gui/widgets.md`, `docs/gui/dialogs.md`, and the code itself. This file only answers "does it already exist, where, and when should I use it".

## Design system categories

The library covers five roles: **Foundations & Materials** (`tokens.css`, `gui-liquid-glass`, `ui-theme`), **Controls** (`@musepi/client-ui-primitives/controls`), **Data & Status** (`@musepi/client-ui-primitives/data`, `ui-charts`, `ui-status`), **Motion & Primitives** (`@musepi/client-motion`, `@musepi/client-ui-primitives/motion`), and **Effects & Sensory** (`@musepi/client-motion/effects`). For send-flight curves, classic effects, plugin seams, and placements, see [motion-effects.md](motion-effects.md).

## How to use this catalog

1. **Check here before writing a component.** Convergence is required: a second appearance is a signal, a third is a defect; extract a named primitive before a fourth. If it is listed, use it.
2. **Ownership decides how you change it.** `client-core` serves desktop and mobile; `desktop` serves the shell.
3. **No styles inside components.** Geometry, colour and motion come from `tokens.css`; a component carries structure and behaviour only.

## Tokens (single source of truth)

`packages/client-core/src/styles/tokens.css` is the only authority for design variables — roughly 500+ declarations. Families and what they are for:

| Family | Purpose | Notes |
| --- | --- | --- |
| `--bg-*` / `--fg-*` | Theme surface and foreground | Derived from the active theme; all 18 presets and both schemes follow |
| `--border-*` / `--glass-hairline*` | Dividers, card hairlines | One ladder for the glass system; do not invent another |
| `--glass-*` | L1 cards / L2 floats / L3 interaction states; floating panes add lit bands, dark sides and a half-pixel outer hairline | Values in `tokens.css`; L1/L2 skins in `gui-glass.css`, the liquid-glass pane in `packages/client-core/src/styles/liquid-glass.css` |
| `--accent-*` | Accent family | Theme hue or an explicit override |
| `--radius-*` | Six-step radius ladder | **Literals are banned**; enforced by `scripts/check-radius-tokens.ts` |
| `--space-*` | 4px spacing rhythm | |
| `--spring-*` / `--gui-motion-*` | Motion curves and durations | Both `prefers-reduced-motion` and the motion toggle must switch off together |
| `--ease-appear` / `--ease-dismiss` / `--ease-one-take`, `--duration-one-take`, `--one-take-offset`, `--one-take-exit`, `--one-take-enter` | Arrival/exit fades and shared-surface (one-take) timing | View-transition groups and snapshots take the documented pair; WAAPI flights read the same pair through `oneTakeMotion()`. Values live in `tokens.css` |
| `--z-*` | Stacking levels | Floats, modals and tips have their own tiers |
| `--gui-grip-*` | Splitter grip geometry and three states | See `SplitterGrip` below |
| `--gui-slider-*` | Slider hit pad, groove, fill, detents, knob, focus, hover and disabled states | Declared in `gui-chat.css` (this family's authority); one family for the in-scope sliders — see `LadderSlider` below and the exception list under it |

## Glass pane (`gui-liquid-glass`)

The floating pane is one primitive: `liquid-glass.css` paints it, `tokens.css` owns the values, and a host opts in with `class="gui-liquid-glass"` plus its radius and layout — no `background`, `border`, `box-shadow`, blur or glow layer of its own. A component that restates the material is a defect; a third copy means the primitive was bypassed.

| Layer | Token | Dark | Light |
| --- | --- | --- | --- |
| Tint | `--glass-pane-tint` | neutral 0.245, 40% | neutral 0.95, 45% (grey, never white) |
| Lit edges (1px top/bottom) | `--glass-pane-band` | `fg` 22% | white |
| Side lines (1px left/right) | `--glass-pane-side` | `fg` 14% | black 24% |
| Outer hairline (0.5px, outside the bands) | `--glass-pane-hairline` | black 50% | black 20% |
| Lift | `--glass-pane-shadow` | 18px, 30% | 18px, 6% |
| Spill length | `--glass-pane-spill` | radius × 1.5 (default 18px) | same |

- **Scope (which surfaces may use it).** Glass belongs to the floating interaction layer only (`design.md` hierarchy L2 float / L3 overlay): a surface qualifies only if it overlaps content, appears/moves transiently, or needs press feedback — otherwise it is a static content card (L1) and takes the solid raised face (raised fill + hairline + shallow shadow, `#W299`). Controls inside a floating pane keep the on-pane tint; controls inside an L1 card keep a solid fill and may use the recessed glass tint only for hover/active states. The one-primitive rule is unchanged: qualifying surfaces share this primitive, never a hand-rolled copy.
- **Anatomy.** A real warp/frost child carries the blur and the displacement; `::after` paints the spill, lit bands, side lines and outer hairlines, all tapering through the arcs so nothing closes into a ring.
- **States are tint swaps.** An interactive or hue-tinted pane mixes into `--glass-pane-tint` (hue variants also `--glass-pane-band`); the `-plain` values exist because a property cannot read itself. Focus changes nothing. The shipped hue variants are `.gui-pane-accent` / `.gui-pane-warn` / `.gui-pane-danger`: each mixes its hue into BOTH the tint and the lit bands at the same share (14%/12%), because light through tinted glass carries the tint — a plain white band on a danger pane reads as a white frame, not as light. Shipped surfaces: warn on the incognito memory chip and options row (`--glass-on-pane-tint-warn`, the on-pane counterpart) and on the queued-messages chip; danger on the disconnected instance pill; a warm breathing glow on the pending approval card (`.sh-approval`, reduced-motion static at 0.6 strength).
- **One pane per stack.** A child of an opaque box bends only that box's fill, so the material belongs on the surface that floats over the page — the composer TRAY, not its inner card. Controls inside it take the on-pane material (`--glass-on-pane-tint`: one step of the shared neutral, no frost) plus the material's own 1px edge — both lit bands and two side lines — because thickness is colour-neutral and the EDGE is what separates a control from the surface under it.
- **Thickness.** Five steps, tint and blur paired and colour-anchored so a pane over the plain page keeps the same overall colour at every rung: `.gui-pane-ultrathin` (32%/28% tint, 2px blur), `.gui-pane-thin` (45%/40%, 4px — the pre-ladder default every pane wore), `.gui-pane-regular` (58%/52%, 8px), `.gui-pane-thick` (70%/64%, 14px), `.gui-pane-ultrathick` (82%/78%, 28px) — light/dark alphas. A step class sets `--glass-pane-tint-step` and `--glass-pane-tint` together (plus `--gui-liquid-glass-blur`); hue modifiers then mix into the STEP token, so an accent pane on a thick host is a thick accent. `--gui-glass-blur` aliases the thick rung for legacy consumers. 外观 → 玻璃底色 clears the shared neutral for every step at once. Recession is `.gui-pane-faded` (tint at 55%), never host opacity — an opacity ancestor is a backdrop root and leaves the frost nothing to sample.
- **Fallbacks.** Tint, edges and lift paint without `backdrop-filter`; win32/linux take the blur from the window material, and reduced transparency keeps a solid surface.
- **Consumers.** The composer tray, welcome suggestion chips, the top bar's capsules and Android/PWA tabs. Capability toolbars zero the fill and `::after`.
- **Contract.** `glass-pane.test.ts` reads the desktop cascade, `mobile-liquid-glass.test.ts` the mobile entry, and client-core's `liquid-glass.test.tsx` the direct mount.
- **Decision record.** `docs/adr/0005-floating-glass-pane.md` holds the rationale and rejected alternatives.

## UI capability packages

A UI capability owns one package at `packages/client/<capability>`, named `@musepi/client-<capability>` (dsh's `dsh-client-<capability>` collapses into our product scope). Components and their CSS Modules live in `src/client/`, slots are declared in `src/client/contract/slots.ts`, and the desktop host renders one adapter per slot. Declare a slot only with a real consumer; components move in with their slots and tests.

### Slots, contributions and the fallback rule

The default UI is itself a contribution to the slot, not a hardcoded copy beside it: a slot renders what is registered, and an unregistered slot renders nothing. Writing the app's own implementation twice — once as a plugin contribution, once as a hardcoded `fallback` — gives one setting two homes that drift. The reference clients both work this way (`ds-bot` registers its default settings rows with `slots.register({ name: 'settings.general.item', … })` and never keeps a slot fallback; `dsh` makes the default UI a plugin and reserves its fallback for the narrow cases below).

`SlotComponentHost`'s `fallback` exists for exactly two cases:

- **The slot must never be blank** — a readout panel whose owner ships a built-in reading. The fallback renders only when no contribution is renderable.
- **`overlay` — the fallback holds state.** The composer slot's fallback *is* the real composer, so the draft lives inside it. With `overlay` the fallback stays mounted for the whole life of the slot: wrapped in a `display: contents` box while it is the visible content (so it lays out as a direct child), and switched to `display: none` when a contribution takes over. Never render it conditionally or unmount it — that is how a draft disappears mid-typing. `test/slot-host-overlay.test.tsx` pins both the identity and the two display modes.

**Cardinality and scope (dsh parity).** Every exact slot declares a `kind` — `single` (later registration wins the cell), `list` (all render, ordered), `keyed` (the host dispatches by entryKey; `conversation.chat.node` by node kind), `chain` (each contribution's pure `select(owner)` is tried in order, first non-null wins and arrives as `matched`; `shell.overlay` is the shipped example), `hoc` (wraps the owner's content) — and a `scope`: `root` (window-level), `session` (mounted only with a session binding; the component remounts when the binding changes), or `session-maybe` (renders without one; the first binding is adopted without remounting, later changes remount — the composer/input slots on the welcome page). The root `main` slot is keyed by destination (`conversation`/`capability`/`notifications`/`artifacts`/`board`/`scheduled`/`prboard`); the legacy exact names `main.<destination>` remain valid and compete in the same pool, later registration winning either way.

| Package | Owns | Status |
| --- | --- | --- |
| `@musepi/client-ui-slots` | `defineSlot` and the declaration authority | landed |
| `@musepi/client-ui-composer` | composer bar/dock and input slots | contract landed |
| `@musepi/client-ui-conversation` | hero, chat-node and session-info slots | contract only; components still in `apps/desktop` |
| `@musepi/client-ui-layout` | main, panel, rail, settings-shell, shell-overlay and browser-host slots | contract landed |
| `@musepi/client-ui-shell` | compatibility barrel over client-ui-layout | landed (barrel) |
| `@musepi/client-ui-settings` | settings extension, section and item slots | contract landed |
| `@musepi/client-ui-sidebar` | sidebar-panel slots | contract landed |
| `@musepi/client-locale` | typed dictionaries, locale preference, compile-time en parity | landed |
| `@musepi/client-ui-primitives` | Shared controls & motion kit: `Button`, `Card`, `Checkbox`, `Switch`, `GuiSelect`, `PresetCombobox`, `SearchField`, `DialogFrame`, `FloatingNoticeCard` (wrapper/pane glass split + `FLOATING_NOTICE_EXIT_MS`), `MenuPopup`, `Disclosure`, `Reveal` (`useCollapse`), `FoldRegion`, `HeightMorph`, `SlidingIndicator`, `ScrollEdgeBlur`, `IconSwap`, `StateIcon`, `StatTile`, `StackedMeter`, `InspectorCard`, `FadeScroll`, `SplitterGrip`, `LiquidPrismGauge`, `ChannelBrandIcon`, `useFlipList`, `useFloatingMenu`, and scroll-edge feathering (`useScrollShadow` / `useDeepScrollShadow`) | landed |
| `@musepi/client-ui-charts` | zero-dependency responsive charts | landed |
| `@musepi/client-ui-status` | `StatusText` and its cross-fade stylesheet | landed |
| `@musepi/client-ui-plugin-market` | `MarketplaceGrid`, `MarketplaceCard`, `MarketplaceVersionChoice`, entry types and market preferences | landed |
| `@musepi/client-ui-chat`, `client-ui-panel`, `client-ui-agents` | their components and CSS | pending |

### Motion primitives quick chooser

| Need | Use | Package | Why |
| --- | --- | --- | --- |
| `0 ↔ auto` collapse with zero reflow | `FoldRegion` | `@musepi/client-ui-primitives` | CSS `grid-template-rows: 0fr ↔ 1fr`; unmounts closed children by default |
| `0 ↔ auto` conditional block keeping state mounted | `Reveal` / `useCollapse` | `@musepi/client-ui-primitives` | Single-reflow CSS height transition, interruptible mid-flight, `inert` when closed |
| `preview-clamp ↔ auto` transcript/tool bodies (`--h`) | `useCollapseHeight` | `@musepi/client-core` | Drives `--h` with custom `closedHeight` preview and `motionDisabled()` fast path |
| `A ↔ B` surface morph (tabs, pill ↔ card, async growth) | `HeightMorph` | `@musepi/client-ui-primitives` | Precompiled spring (overshoot on expand, critically damped on shrink to prevent clipping) + `ResizeObserver` zero-thrash retargeting |
| Single-select vertical rail wash (sidebar, settings nav, palette) | `useSlidingThumb` | `@musepi/client-core` | Shared `.gui-slide-thumb` wash tracking `[data-active]` rows across scroll |
| Variable-width horizontal tabs / pill bar indicator | `SlidingIndicator` | `@musepi/client-ui-primitives` | Self-contained GPU-composited pill/underline with rAF-coalesced `ResizeObserver` |
| Reordered list rows vs stacked notification deck | `useFlipList` / `useDeckFlip` | `ui-primitives` / `client-core` | Batched read/write GPU-only FLIP; `useDeckFlip` handles in-flow ↔ absolute deck slots |
| Progressive scroll-edge blur with zero color seam | `ScrollEdgeBlur` (`progressive`, default `true`) + `ScrollHeaderHost` / `ScrollFloatingHeader` | `@musepi/client-ui-primitives` | Self-contained 5 self-masked blur layers (`1–14px`) with zero tint wash, tightly bounded layer heights, and compositor-driven scroll-offset ramp (`timeline-scope` + `scroll-timeline` over `--edge-blur-ramp`, default `36px`; staggered per-layer `opacity` with zero parent Backdrop Root and `visibility: hidden` at rest; `--edge-blur-top-solid` / `--edge-blur-end-solid` / `--edge-blur-tail`, `--edge-blur-solid` falls back for top edge only so bottom blur never inherits top header height); `ScrollHeaderHost` lifts toolbars/identity heads outside masked scrollers and `data-scroll-dissolve-target="top" \| "end" \| "both"` dissolves scrolled rows smoothly via `@property --edge-dissolve-*-p` before hitting the edge (boolean fallback for unsupported engines and reduced motion). On Android/HarmonyOS mobile (`client-core`), full-width bands stay `backdrop-filter: none` and use zero-cost `mask-image` dissolve (`tr-root`, `.ams-body`, `.bm-hub-body`). |

**Naming.** `client-ui-plugin-market` is dsh's `ui-plugin-market` and holds the plugin catalog grid; the peer binding (`MarketplacePanel` → `SessionClient`) stays in `client-core` as the host adapter. `client-ui-charts` holds the app's own charts (settings → usage). Model-authored ```ui answer blocks belong to a separate `client-ui-answer-blocks` package: the block catalog's `BarChart`/`LineChart` are model-visible block types, not these React components. A settings usage page, if extracted, is `client-ui-usage`, not a Cordis plugin.

The desktop host re-exports the moved slot constants from `slot-host.tsx` during migration, so existing imports keep working; new code imports the capability package directly. Pure slot selection (list merge, chain election, per-kind/slot/prefix picks) lives in `lib/slot-core.ts`, the registry subscription in `lib/slot-registry.ts`, and the mount engine with its synchronous component cache in `lib/slot-host-engine.tsx` (all under `packages/client-core/src/lib/`); desktop `slot-host.tsx` is the shim that narrows the props types and publishes the bindings. Settings has since split at the shell: the `settings-shell` plugin owns the `settings.shell` seat and renders `settings.section` contributions inside it, and the notes/artifacts surfaces became the `panel-notes`/`panel-artifacts` plugins (`panel.tab.notes`, `panel.tab.artifacts`, keyed `main` `artifacts`). The sidebar remains one contract package until a real consumer splits it.

## Desktop shell (`apps/desktop/src/components/`)

| Component | Purpose | When to use |
| --- | --- | --- |
| `GuiSelect` | Frosted dropdown (`@musepi/client-ui-primitives`) | Any enum choice; renders as the segmented control when there are two options |
| `FeedbackActionButton` | Action button with `idle → loading → success / error` state machine and `MorphIcon` transitions | Any verifiable or transient action (connection test, copy, verify, sync); stays in desktop shell because it binds desktop sensory feedback |
| `PresetCombobox` | Curated preset chips paired with an editable text input (promoted to `@musepi/client-ui-primitives`; desktop shim re-exports) | Endpoints, models, templates, or any setting with common presets plus custom overrides |
| `ContextMenu` | The unified floating menu | **Every** floating menu; never invent another menu style |
| `DevServersSection` | Running dev servers, browser start page | `ManagedBrowserPane.tsx`; merges the port scan with terminal announcements |
| `SplitterGrip` | The pill for a resizable seam | Any new splitter; **never hand-write `<span className="gui-split-grip">`** |
| `WorkspacePageHeader` | Page-level title header (icon/title/description/actions) | Board, task center, capability center and similar pages |
| `RightRail` | The 44px right-edge icon column | The entry point to the right panel; **must render even while the panel is collapsed** |
| `ContextPanel` | The right panel itself (tabs, split, maximize) | The only container for right-panel content |
| `ArtifactsPage` | The left-rail 产物 page: workspace artifact gallery + entry viewer | `plugins/panel-artifacts/page.tsx` — the page twin of the same plugin's panel surface; both read `useArtifactScan` and render through `ArtifactEntryView`, so the library has one scan and one viewer at two widths |
| `SidebarToggleButton` | Persistent upper-left fold control, destination-aware quick menu and clip anchor | One button in `.gui-side-keeper`; heads reserve its 26px rect, folding leaves one 8px rail/chat gutter; quick menus follow the docked destination |
| `MemoryModePicker` | Shared persistent/incognito/temporary options and welcome chip | All creation entries; do not fork labels, privacy rules, or the shared `gui-liquid-glass` row |
| `NotificationCenter` | Toast-history bell, badge, feed + detail popover, inbox entry | Header trailing group; history only from `notification-history.ts`; the inbox is a full-window dialog on that feed |
| `LadderSlider` (thinking) | The model's thinking-level slider, with `Auto` and the model ceiling | `components/LadderSlider.tsx`, under the agent tab's model card; a drag commits on release, rungs above the ceiling stay visible but unreachable. Head is one line (`Thinking level` + the current level) and there is no caption row |
| `LadderSlider` (settings) | Detent ladder for a numeric setting that declares presets | `components/settings-controls/LadderSlider.tsx`; the thumb tracks the pointer freely between detents, while a release and the arrow keys land on declared values. Same track as the thinking ladder, its own head |
| `SliderTrack` | The track both ladders render | Exported by `components/LadderSlider.tsx`; the only track markup in the product — a new ladder supplies labels and a head, never a second rail |
| `--gui-slider-*` consumers | The two custom ladders and two opted-in native ranges | Both ladders render the one `SliderTrack`; the only native `<input class="gui-range">` call sites are the notification master volume (`settings-sections/notifications.tsx`) and the companion size (`settings-sections/companion.tsx`). Scope and exceptions: see below |
| `SecretSettingsSection` | The secret vault page | `apps/desktop/src/plugins/ui-secrets/page.tsx`; the protection card's **title is the state** (`本机密钥文件` / `口令保护` / `已锁定`) with the connector relation as one line, `保险库 · N` + a quiet search + add, then **one body only** (`form ? form : empty-or-rows`), eased by `HeightMorph` on the body state. Rows are `gui-agent-card`; a row's third line names the MCP servers granted that key. `范围` is read-only (only a secret-request card can scope to a workspace); `交付方式` is a real `Segmented` — `secret.set` always accepted `delivery` |
| Host bands for `SplitterGrip` | `.gui-resize-x--side` / `.gui-pane-resize-x` / `.gui-dock-handle` | The positioning layer for each of the three seams |
| `MarketplaceDetailDialog` | Plugin detail page (versions, description, skills, footer actions) | `components/MarketplaceDetailDialog.tsx`; its stylesheet is `styles/gui-marketplace-detail.css` |
| `.gui-side-panel-row` | Dense list-row geometry (gap, height, radius, hover/`--active`) | Every dense labelled row; add trailing furniture, never re-declare it |
| `PrChecksList` | A PR's CI, itemised, on demand | `pr-center.tsx`; gh `bucket` decides (`cancel` = failure) |
| `.gui-rail-btn--wide` | The rail row, expanded | Same button, one state wider: rows transition their own width/height/padding/gap, and `.gui-rail--wide .gui-rail-group` stretches the footer so its controls stay rows instead of centred squares |
| `BrandMark` + `.gui-rail-brand-mark` | The MusePi sphere; the mark box | `BrandMark` draws the icon-matched headphone sphere. Box: circle, no ring, `overflow: hidden`. Size follows the rail and INVERTS the usual instinct — 22px folded, 28px open. Art tilts 16° on hover/focus, never resizes the box |
| `.gui-account-face` | Avatar plus its status dot | One fixed-size box holding both, so the dot keeps a constant offset from the picture. Anchored to the button, the dot walked across the avatar whenever the rail changed width |
| `RailCommunityLinks` | One line closing the rail: GitHub mark, star and issues | `AppRail.tsx` via the `community` prop, rendered AFTER the account so it is the last row. One line, not two — same destination, reads as a footer note. Folds by `max-height` |

**Desktop stylesheets have one home: `apps/desktop/src/styles/`.** Every sheet is a `gui-*` family file there; a component that needs one imports it from that directory (`../styles/gui-<name>.css`) and never ships a sibling `.css` of its own. The last holdout, the marketplace detail sheet, moved in from `components/` so the cascade has no section without an owner.

**Slider contracts.** The shared track, drag, accessibility and scope contracts live in [sliders.md](sliders.md).

## Shared components (`packages/client-core/src/components/`)

Shared by desktop and mobile; changes must be verified on both.

| Group | Component | Purpose |
| --- | --- | --- |
| `shell/` | `Segmented` | Segmented control (one thumb); **every** multi-way choice uses it |
| `shell/` | `Composer` | Composer input, shared by desktop and mobile |
| `shell/` | `HeaderBar` / `MobileTabBar` / `MobileSettings` | Shell navigation |
| `shell/` | `ConfirmDialog` / `Banners` / `Toasts` / `ApprovalCard` | Confirmation, banners, toasts, approvals |
| `shell/` | `DotMatrixMark` / `MatrixLoader` / `ShinyText` / `BlurText` | Brand and loading motion |
| `common/` | `FoldRegion` | Collapsible region |
| `common/` | `SearchField` | One search field for every list filter (`field` 34px / `compact` 28px / `touch` 44px); surface from `--control-*` tokens |
| `panels/` | `BoardPanel` / `FilePanel` / `ScheduledPanel` / `VoicePanel` / `WorkspacePanel` | Right-panel surfaces |
| `agents/` | `AgentsPanel` / `AgentDrawer` | Subagent HUD and detail |
| `marketplace/` | `MarketplacePanel` | Peer adapter to `SessionClient`; the market grid/card surfaces live in `@musepi/client-ui-plugin-market` (the capability page re-skins it, never copies it) |
| `charts/` | `BarChart` / `LineChart` / `Donut` / `Gauge` / `KLine` / `Sparkline` | Charts |
| `progress/` | `ProgressMeter` | Progress |
| `transcript/` | `BranchSummaryDivider` | The inherited-history boundary; leads with the shared `GitFork` glyph and keeps the label as its accessible name |
| — | `image-lightbox` / `image-morph` / `image-zoom` | Image viewing |

## Search (`packages/client-core/src/`)

- **`SearchField`** (`components/common/SearchField.tsx`) is the only search input — see its row above. Matching is never the field's job.
- **`TextSearchIndex`** (`lib/text-search.ts`) is the only matcher behind a search field:
  - **Two key kinds.** `fuzzy` holds short identifying text (names, titles, labels, readable ids) and matches as a substring or a word-start subsequence; `substring` holds long text and opaque ids (descriptions, config keys, paths, UUIDs) and matches only as a contiguous substring.
  - **One fold.** Both key kinds and the query ignore case, width (NFKC), U+0300–U+036F diacritics and letter strokes (`ł`, `ø`); marks that change a letter, such as kana voicing, stay. So `web` finds `ＷＥＢ` and `lodz` finds `Łódź`.
  - **Word-start fuzzy.** A subsequence must start at a word start — after a separator, at a camel-case hump, or at any CJK character — so `cpt` finds `Compact` while `fab` does not match inside `Refactor build`.
  - **Terms and tiers.** The query splits on whitespace and every term must match some key. A term scores its best tier: fuzzy exact, fuzzy prefix, fuzzy substring, fuzzy word-start subsequence, then a substring-key hit; equal totals keep build order. `search` returns the build list itself for a blank query; `rank` returns scored hits and nothing for a blank query.
  - **Every language is a key.** Pass the translated and source text — the settings search passes en-US, zh-CN and the active locale — so a query in either language hits.
  - **Immutable and DOM-free.** Build an index when the list or a label's language changes, not per keystroke; the settings search caches one index per rows array and locale, and the palette builds small per-query indexes.

**Consumers:** the settings nav and its schema-row results (`apps/desktop/src/lib/settings-search.ts`) and the command palette (`apps/desktop/src/components/CommandPalette.tsx` — commands in both languages, settings pages and rows, session titles). Session content search (`session.search`) and the plugin market keep their own indexes and are not routed through this primitive.

## Hover cards (one recipe)

Both sidebar hover cards — the session card (`SessionHoverCard.tsx`, 288px) and the project card (`ProjectHoverCard.tsx`, 240px) — are **one** recipe in `gui-chrome.css`, `.gui-hover-card` plus its `-title` / `-meta` / `-dot` / `-rows` / `-row` / `-icon` / `-label` / `-text` / `-chip` parts. The card blocks that follow it declare only what their content changes; a new popover starts from these parts instead of copying six declarations.

| Part | Value | Why |
| --- | --- | --- |
| Surface | L2 glass: `color-mix` overlay + `backdrop-filter` + the six-layer shadow | Same layer as `.gui-menu-popup`; never a second glass family |
| Title | `--ui-font-size`, weight 600, `line-height: 1.35` | One title size for both cards |
| Meta line | `--ui-font-size-xs`, 2px dots, one accent chip | A short readable fact line, not a label/value stack |
| Row box | `--ui-font-size-xs`, `var(--color-text-muted)` with the name cell at `var(--color-text)`, 6px gap, `3px 4px`, 12px icon at 0.75, one-line ellipsis | The 4px inline padding is the hit area and the text grid. The row and its icon are muted; only the name is full-strength — a card-specific rule must not re-declare `color` on the row, or it ties on specificity and wins on source order |
| Row group | `.gui-hover-card-rows`: `1px` step | A stack of facts scans as one grid instead of five separate blocks |
| Entrance | Two-phase: base `opacity: 0`, `--entered` flips opacity to 1 **and** starts `gui-hover-card-in`, whose keyframe animates **transform only** (140ms `--spring`); direction from `--gui-hover-card-shift-x` / `-y` | A one-gesture slide on a two-phase reveal. Animating opacity on a `backdrop-filter` surface makes Chromium skip backdrop sampling on the real compositor, so the frost vanishes for the whole fade (see below) |
| Hidden state | The base `opacity: 0`, cancelled by `--entered` | With `animation: none` under reduced motion or `.gui-motion-off`, `--entered` has already set opacity 1, so the card lands visible instead of stuck transparent |
| Reduced motion | `animation: none` on `.gui-hover-card--entered` under `prefers-reduced-motion` and `.gui-motion-off` | The slide is dropped; the opacity flip is not an animation, so it still applies |

**What legitimately differs by content:** width (360px with a two-line title clamp for session titles; 240px with a single-line title for a project name), the list (the project card's directory list has its own height cap and scrolls, clamped by `fitProjectCard`; the session card caps itself at `min(560px, 100vh - 16px)` and scrolls only its needs-you list, so a long approval never pushes the quick-reply box off screen), and the entrance direction (the session card slides in from the row's right, the project card from above or below, including its `--above` flip).

**Hit areas are honest.** A row carries `.gui-hover-card-row--action` only when it does something, and the element that paints the wash is the element that acts. The project card's directory row **is** a `<button>` filling the row box, so the wash covers exactly the 212px that navigates. The session card's fact rows are read-only and carry no wash, but **the card itself takes the pointer** since 2026-11-29 (its needs-you block holds Approve/Deny and a quick reply): opening the pointer gave the rows no action, and `test/hover-card-geometry.test.ts` pins both halves. `.gui-hover-card-chip` is shared and both cards keep their own chip label source.

**Why the entrance does not fade.** The recipe's hidden state is a base `opacity: 0`, and `--entered` flips it to 1 in one step while the keyframe animates transform only. That is the repo's measured rule for every frosted float layer: animating opacity on a `backdrop-filter` element makes Chromium's real-screen compositor skip backdrop sampling, so the card reads as plain translucency for the whole fade and snaps to frosted only when the animation ends. CDP screenshots use offscreen compositing and still show blur, which is why this cannot be caught by a style probe — see `docs/gui/design.md` (two-phase enter) and `docs/gui/implementation.md` §6.5, and the three shipped examples (`.gui-menu-popup`, `.gui-board-focus`, `.gui-suggest-chip--expand`, whose blur-in rides the chip's own label while the pane only translates).

**The opaque fallback is part of the recipe.** `packages/client-core/src/styles/overlay-fallback.css` loads after every component sheet and replaces the translucent fill with the flat opaque `--color-surface-raised`, dropping `backdrop-filter`, in three situations: `[data-platform="win32"]`, `prefers-reduced-transparency: reduce`, and `@supports not (backdrop-filter: …)`. It names **`.gui-hover-card`**, not either card, so a third card on the recipe is covered without editing that file. The win32 and reduced-transparency branches are proved for both cards by computed style in `hover-card-geometry.test.ts` (and the test also proves the glass state survives off those branches); the `@supports` branch cannot be forced in a supporting browser but shares the same selector list.

Contracts: `apps/desktop/test/project-hover-card.test.tsx` (state, portal, flip), `apps/desktop/test/session-fork-badge.test.tsx` (the session card's fork line), and `apps/desktop/test/hover-card-geometry.test.ts` (real Chromium: both cards' padding, row step, title clamp, the transform-only entrance, the two-phase pending frame, reduced motion landing immediately, the whole directory row being clickable, and the opaque fallback on win32 / reduced transparency).

### The convergence rule behind it

The user's report was not "make the session card prettier" but "why does the project card look more finished?" — a **finish divergence** between two siblings built at different times. The rule it produced, which applies to the next popover as much as to these two:

1. **A newer component that reads as more finished sets the reference.** When a newly built surface visibly out-finishes an older sibling, the older one converges on it; the newer one's choices become the starting point for the next surface instead of being rediscovered. Divergence in finish between siblings is a defect even when both are individually acceptable.
2. **Name the ingredients, not the taste.** The three that produced this difference are concrete and reusable: a **dense row grid with honest hit areas** (a real vertical step and a 4px inline pad, on the element that acts), **one structured meta line** (dot separators plus one accent chip) instead of a label/value stack, and **a one-gesture slide on a two-phase reveal** — the card mounts at `opacity: 0` with no animation, `--entered` flips opacity in one step, and the keyframe slides it 4–6px. Copy the ingredient, not the pixels; note that the slide, not a fade, is the ingredient — animating opacity on frosted glass breaks the frost (see *Why the entrance does not fade* above).
3. **Extract on the second copy, not the fourth.** The two cards had already copied the same six declarations into one file. The recipe (`.gui-hover-card` + its parts) is that extraction, so a third hover card consumes it rather than adding a third copy.
4. **Counter-rule: convergence never restyles behaviour.** A row gets a hover affordance only when clicking it does something. The project card's directory rows open, the session card's rows are read-only, and that asymmetry is correct and stays — the row grid converged, the hit area did not. Convergence is about finish, never about giving a surface an action it does not have.

## One row shape (a rail that folds keeps its leading edge)

A column that changes width between two states must keep every band on ONE padding chain, or each band joins a different formula and they drift apart. The rail had three (header, rows, footer), each split again into collapsed and wide variants — nine rules reconciling edges by hand, and the mark still sat ~45px right of the destinations.

The fix is the shape KiroCrew uses: **one container inset, one row inset, and rows that only change width.**

1. **Never centre a row in one state and start-align it in another.** Centring computes the glyph's x from the row's width, so widening moves it; start-aligning with a fixed pad keeps the leading edge while the width grows to the right.
2. **One rule per element, both states.** A second declaration for `:not(.wide)` is the shape of this bug — the two rules then fight and the later one wins invisibly.
3. **Bands stretch to the container.** A content-sized band is centred by its parent's `align-items`, which silently shifts it by half the container.
4. **Keep the row HEIGHT constant.** A 2px difference per row accumulates: six destinations move the last one 10px, which reads as the column jumping.

Measured contract: every band's leading glyph sits at the same x in both widths, and that x does not change when the rail folds. `scripts/gui-probe-scenarios/rail-bands.tsx` asserts it per theme.

## Entrance origin (grow from the trigger, never the centre)

A surface opened by a control grows from the edge or corner touching it. A scale with no `transform-origin` uses the box centre, so the surface inflates out of its own middle, detached from the click.

1. **Compute the side; do not guess it.** `useFloatingMenu` already derives `pos.up` / `side` / `align` and sets the origin inline. A popover that positions itself another way owes the same computation — a hard-coded `top left` is only right while it happens to open down-right.
2. **In-place changes grow from the side they belong to.** An armed chip takes `left center`. The one exception is a selection bar marking a row: its centre *is* the trigger.
3. **Rotation and uniform decoration are exempt** — spinners, pulses, pet hops, a horizontally stretching drop indicator.
4. **The exit collapses toward the trigger too**; anchoring only the entrance makes dismissal read as a vanish.

Audit is a grep for `scale(` blocks without `transform-origin`; the 33 that remain are decoration or closing states, and each new one must be justified as such.

## Press gesture (a centred control presses in place)

A press is a **scale, never a displacement**. A control whose resting transform also carries a centring (`translateX(-50%)` under `left: 50%`) must keep the two in separate custom properties — `.gui-agent-island` uses `--gui-island-shift` for the centring and `--gui-island-press` for the gesture — so a surface that centres the same control by LAYOUT can zero only the shift and keep the press. The settings effects preview (`.gui-effect-preview-identity`) is that surface: a flex row centring the real pill, which used to jump half its width left on click because `:active` re-declared the whole transform. A zero shift is `translateX(0)`, never `none` — `none scale(0.97)` is an invalid transform and drops the gesture. `test/agent-island-geometry.test.ts` drives the REAL `:active` through CDP `CSS.forcePseudoState` (an injected rule setting `--gui-island-press` only proves the variable works and stays green with the bug restored) and asserts the pressed pill's centre x is unchanged in both surfaces while the pill measurably narrows in both. Any new pill that composes a centring transform with a press follows the same split.

## Open cost (a click-mounted surface paints first)

A surface that mounts on a click must not build its heavy subtree in the mount frame. Two rules follow from the measured agent tab: **a heavy list mounts after the first painted frame or on demand, never behind a folded disclosure on mount** (`session.agent`'s model catalogue mounts on first disclosure open and stays mounted; measured 316ms → 22ms on a 260-model catalog), and **a list that can be re-mounted seeds from a cached snapshot while still re-reading** (`ModelSelector`'s `catalogCache`, keyed by the read: `session:<id>` / `registry`). A seed must never outlive its truth: a failed re-read deletes the entry and clears the rows, and the map is bounded and least-recently-used because no event reports a closed session. A fold/unfold animation that changes `width` re-lays out the panel and reflows its flex siblings every frame — animate `transform`/`opacity` on the contents instead, snap the box (width AND gutter margin) once, and exclude any child that owns its own motion (`.gui-pane-resize-x`, `.gui-agent-dock`) from the contents rule. Guards: `test/agent-info-pane-open-cost.test.tsx` (first frame reads no catalog and builds no rows; the list appears only after the disclosure opens; a re-mount seeds from the cache; a rejecting re-read leaves no rows and poisons no later mount) and `test/panel-fold-reflow.test.ts` (width, left edge and gutter hold until the single snap; the dock stays visible through its exit).

## Overflow contract

A scroll container declares **the axis it uses and the axis it must not use**. Setting only one of `overflow-x` / `overflow-y` leaves the other computing to `auto` (the CSS spec forbids `visible` as a companion), so a vertical list silently becomes a horizontal scroller too — and the first row wider than the content box grows a scrollbar under content that was already complete. That shipped on the project hover card ("内容明明显示完整却出现了不该出现的横向滚动") and appeared in ~70 other desktop rules, so this is a guarded class rule, not a card patch.

1. **One axis scrolls; the counterpart is explicit.** `overflow-y: auto; overflow-x: clip;` is the standard vertical-list shape. Prefer `clip` over `hidden` when the container may hold `position: sticky` children: `hidden` makes the box a scroll container and silently breaks the sticky offset.
2. **`nowrap` content ellipsizes or wraps.** A single-line row gets `overflow: hidden; text-overflow: ellipsis` on the text cell plus a `title` carrying the full value; it never scrolls sideways to reveal what is already shown.
3. **Horizontal scrolling only where it is declared and named.** A genuinely horizontal container (tab strip, code block, data table) declares both axes and is listed in `scripts/check-overflow-axis.ts` → `HORIZONTAL_SCROLLERS` with a one-line reason; that list is the single source of truth, so an entry cannot go stale here while the guard still enforces it.
4. **Shorthand is fine.** `overflow: hidden` sets both axes by definition, so it needs no counterpart.
5. **A fixed-size control clips its own content** (`CLIPPED_CONTROLS`): an absolutely positioned control with `overflow: visible` passes its content's scroll extent to the nearest scroll container, so one leak grows a horizontal bar under a vertical list.
6. **Animation clipping releases at rest** (`SETTLED_RELEASE_SELECTORS`): a container that clips only so its height/fade animation reads correctly (Reveal, FoldRegion, HeightMorph) must return to `overflow: visible` once settled and open. Permanent clipping slices anything that paints outside its box — hover-lift shadows (`0 6px 18px` on `.gui-btn:hover`) and focus rings on controls near the edge (the settings test-notification button's shadow cut at its Reveal section's foot). While animating, the clip is inline (JS-driven primitives) or class-driven; at rest it is gone.
The guard fails on: a rule that declares one axis alone, a horizontal scroller that is not on the list, a list entry that no longer scrolls sideways or no longer exists (a stale exemption is how an allowlist turns into a place bugs hide), and a settled-open animation container that still clips. Contracts: `scripts/check-overflow-axis.ts` + `scripts/check-overflow-axis.test.ts`; the card's real-Chromium proof (both `scrollWidth === clientWidth` and its placement beside the sidebar) is `apps/desktop/test/project-hover-card-geometry.test.ts`.

**Generated output is not scanned.** The guard takes its stylesheet list from git — tracked files plus untracked-unignored, minus ignored paths — and prints the rule that skipped each generated sheet. `apps/desktop/src/styles/tailwind.out.css` is a build artifact (`apps/desktop/.gitignore:1`), and its utilities such as `.overflow-y-auto` declare one axis by construction; scanning it turned a developer who had built first red while clean CI stayed green. Asking git rather than maintaining a generated-file list means a new generated sheet is skipped the moment it is ignored — and an untracked sheet that is *not* ignored is still scanned, so writing a new file cannot dodge the guard.

## Glass and motion

A backdrop-filter surface only samples its backdrop while nothing between it and the compositor moves wrong: an animated `opacity` (or `filter`) on the frosted element itself or on any ancestor makes the real screen compositor skip backdrop sampling for the whole animation — the glass vanishes mid-motion and snaps back at rest, and off-screen (CDP) capture hides exactly this, which is how the defect survived screenshot review twice. The reference stack's rules, absorbed here after the notification deck measured them on a real screen:

1. **Motion targets a wrapper; the pane only paints.** When one element both moves (FLIP, fold, exit flight, swipe) and frosts, split it: the outer box takes positioning and every animation, the inner pane carries fill/backdrop/shadow and never animates. The deck peek then hides the pane's *content*, never the pane — its own edge is the peek. A transform-*only* entrance may still ride the pane itself (the hover-card recipe, `implementation.md` §6.5, is proven on a real screen); scale travel and opacity may not.
2. **Recession is a tint step, never opacity on the host.** Below-1 opacity anywhere on or above the pane voids its own blur. Muted/passive/deck-shell states mix their tint toward transparent instead (`.gui-pane-faded`, shells).
3. **Accepted exceptions are narrow**: a *leaving* element may fade (its glass dying with it is invisible), a scrim may fade in only after its first composited frame (two-phase enter), and whole-view transitions may crossfade the world. Everything else — arrivals, folds, member entrances on ancestors — is transform-only. Reduced motion collapses durations to **0s, never 0.01ms**: any non-zero global duration manufactures a transition on every animatable property (default `all`), whose first frame samples the old value — on virtualized lists that one-frame trail is a measured scrollHeight jump plus scroll-anchoring shove (the reference centre hit 160–2288px jumps the same way). Where the engine has no `backdrop-filter` at all, glass solidifies instead (`@supports not` in `tokens.css` + `liquid-glass.css`): opaque themed fills follow the same tokens, warp layers hide, and a glass button's focus ring rides `--gui-lg-focus-offset`.
4. **Outer paint needs host room.** A pane's outer shadow and rim hairlines paint outside its box; a clipping scroll container hosting panes must inset them by the glow's reach, or the glow is sliced squarely at the clip edge (the reference centre keeps its `0 0 18px` glow on every feed card and reserves 12px of sheet inset / 16px on the page list for exactly this; selection is a tint step over the same glow, never a shadow change). Contracts: `apps/desktop/test/action-toast.test.ts` + `packages/client-core/test/toasts.test.tsx` (wrapper/pane structure, transform-only arrivals), `apps/desktop/test/update-toast.test.tsx`, `apps/desktop/test/notification-feed-fold.test.tsx` (no opacity frames in fold travel).

## Dialogs and boards

- Every dialog goes through `DialogFrame`; rules in `docs/gui/dialogs.md` (size tiers, scroll container, focus, modifier specificity).
- Board and inline card geometry, registration parity and source text rules are in `docs/gui/widgets.md`.
- **Location rows (`ConnectionLocationRow`, `.gui-loc-row`)**: the one row anatomy for both connection axes — rendered by the instance list in `InstanceManagerDialog` and the host list in `ConnectDialog` from the **same component**, so the cells land at the same x in both. The differences are props, not layout: `leading` is `"dot"` (a presence mark) or `"glyph"` (a kind icon), and both sit in a **fixed-width `.gui-loc-lead` box**, so the name starts at one offset either way. `status` is **always rendered**, which is what puts the trailing slot at the same offset from the row's trailing edge on every row; `action` is an optional trailing control rendered as a **sibling** of the row button, inside an always-reserved fixed-width `.gui-loc-action` slot so a row without a control does not widen its button. The row box itself is a `<button>` (`.gui-loc-row-main`) — the wash and the hit area are one rectangle (M86) — and a destructive control is never nested inside the target it destroys. The name column is a **fixed share** of the row (`--gui-loc-name-w`), not content-sized: a content-sized name pushed `where` right by its own length, so the location column started at a different x in each list. `where` states a machine, never a tunnel's loopback address. Lists are `<ul class="gui-loc-list">`; `.gui-loc-list--scroll` exists only for the wizard's standalone dialog — inside the manager the dialog body is the one scroller (see *Overflow contract*). The geometry contract renders rows **through the component** (`renderToStaticMarkup`) rather than hand-written markup, so the fixture cannot drift from what ships; it compares name/where x exactly across both lists and the status slot's offset from each row's trailing edge exactly. Contracts: `apps/desktop/test/instance-manager-axes.test.tsx` and the real-Chromium `apps/desktop/test/connection-locations-geometry.test.tsx`.

- **Shared checkbox (`Checkbox`, `.gui-checkbox`)**: the one custom-drawn checkbox for product forms and menus — a `button[role="checkbox"]` over the shared control tokens (18px rounded square, accent fill with an accent-ink glyph; Space/Enter toggle for free). `indeterminate` announces `aria-checked="mixed"` and resolves to checked on activation. A visible `label` is the accessible name; icon-only boxes pass `ariaLabel`. Disabled boxes neither click nor paint hover (the hover rule excludes `:disabled`), and the hit target is ≥32px, rising to ≥44px under a coarse pointer. Never use `accent-color` on a native checkbox on a product surface. Contract: `packages/client/ui-primitives/test/checkbox.test.tsx`.

When adding a component, update its row here and record the contract it follows in `docs/gui/design.md`.

## Tool cards (unified carrier contract)

Both built-in tool renderers (`packages/client-core/src/tool-render/tools/*.tsx`) and extension tool views (`packages/coding-agent/src/plugins/**/ui/tool-view.tsx`, loaded via `clientExtensionLoader`) share **one dispatch plane** (`tool.call.toolview` Cordis keyed slot) and **one carrier surface** (`ToolView` + `tool-render.css` `.tv-*` tokens). Extensions never build a parallel card shell or bypass `ToolView` chrome.

### Carrier modes

| Mode | Contract fields | Owns chrome | When to use |
| --- | --- | --- | --- |
| **Standard collapsible card** (default) | `Summary` + optional `Body`, `Icon`, `HeadActions` | `ToolView` (`.tv-card`, `.tv-head`, status dot/spinner, live elapsed timer, intent head, `useCollapseHeight`, `.tr-stream`) | Every process or data tool call (built-in and extension) |
| **Standalone deliverable card** | `Card` + `static: true` | Renderer (must mount inside `.tv-scope` / `.tv-card` token bridge) | Deliverables with no folded form (e.g. `library` app cards) |
| **Additive swarm surface** | `SwarmCard` alongside `Summary`/`Body` | Host (gated by `taskCardStyle`) | Companion floating summary (e.g. `task` swarm avatar grid) |

### Authoring rules (built-in & extension)

1. **Inline-only `Summary`.** `Summary` renders inside `<button class="tv-head"><span class="tv-sum">…</span></button>`; never emit block HTML tags (`div`, `pre`, `p`, `ul`, `ol`, `li`, `table`, `section`, `article`, `header`, `footer`, `h1`–`h6`) inside it.
2. **Canonical primitives & `.tv-*` classes.** Built-in renderers compose `packages/client-core/src/tool-render/parts.tsx` (`Badge`, `Badges`, `PathText`, `KvGrid`, `Kv`, `Row`, `Note`, `Output`, `CodeBlock`, `ResultText`, `ResultImages`, `ResultVideos`, `DiffBlock`, `AgentLink`). Isolated extension `tool-view.tsx` modules (which cannot import `parts.tsx`) use the host's `.tv-*` CSS classes (`tv-list`, `tv-row`, `tv-row-key`, `tv-row-val`, `tv-kv`, `tv-badges`, `tv-badge`, `tv-out`, `tv-pre`, `tv-pre--wrap`, `tv-pre--error`, `tv-note`, `tv-prose`, `tv-faint`, `tv-err-text`) instead of hand-written inline styles.
3. **No inline style chrome or literal colours.** `style={{ ... }}` in tool renderers is restricted to dynamic runtime values that cannot be static classes: CSS custom properties (`--*`) and `aspectRatio`. All colours, spacing, borders, and typography resolve through `--tv-*` tokens (`tool-render.css`).
4. **Structured results, not raw `<pre>` / `JSON.stringify` dumps.** Parse `result.details` and text blocks into structured rows/key-value grids/badges/notes or `<ResultText>` (built-in) / `.tv-out` + `.tv-pre` (extension). Raw `JSON.stringify(...)` belongs only in the unknown-tool fallback (`generic.tsx`).
5. **Host-agnostic boundary.** Tool renderers run in desktop, mobile, browser, and HTML session exports; never import `node:*`, `@musepi/pi-coding-agent`, or `apps/desktop/*`.

Existing legacy debt is frozen per file and per rule in `scripts/tool-card-carriers-baseline.json` and enforced by `scripts/check-tool-card-carriers.ts` (ratchet-down only: growth fails CI, debt reduction prompts `--write` to tighten the baseline).

## Guards (code beats prose)

A prose rule is advisory; a check is a contract. Where a standard can be verified mechanically, it has a guard wired into `bun run check:tools`, so breaking it fails CI rather than review:

| Guard | Enforces |
| --- | --- |
| `scripts/check-radius-tokens.ts` | No literal `border-radius`; every `--radius-*` is defined |
| `scripts/check-overflow-axis.ts` | A stylesheet rule sets both overflow axes (or the shorthand); a horizontal scroller is named in the guard's allowlist with a reason; no stale allowlist entry; gitignored build output is skipped and each skip names its rule. Its own suite runs in CI |
| `scripts/check-changelog-i18n.ts` | A released bullet has exactly one `- EN:` child; every `[Unreleased]` line is a category heading, a bullet, or an indented child of one — an untitled paragraph fails with its line |
| `scripts/check-disabled-hover.ts` | A class with a `:disabled` rule excludes the pointer in `:hover` (`:hover:not(:disabled)`) or resets it (`:disabled:hover`); generated asset bundles are exempt |
| `scripts/check-splitter-grip.ts` | Only `SplitterGrip.tsx` may emit the grip class; the drag state keys off the pill's own `data-resizing`, never the global `body.gui-resizing`; the retired `.gui-resize-grip` stays gone |
| `scripts/check-tool-card-carriers.ts` | Ratchet-down architecture & style guard across built-in and extension tool renderers: host-agnostic imports, inline-only `Summary`, `.tv-*`/`.tr-*` namespace, no inline style chrome (only `--*` / `aspectRatio`), no literal colours, no raw `<pre>` or `JSON.stringify` dumps (`scripts/tool-card-carriers-baseline.json`) |
| `test/splitter-grip.test.ts` | The grip primitive's tokens, three states, and seam geometry |
| `test/slider-tokens.test.ts` | The shared slider token family, the one `SliderTrack`, the native range colours and the model disclosure's focus contract |
| `test/thinking-ladder-geometry.test.ts` | Real-cascade geometry: the one-line head at the narrowest Agent pane, the absent caption row, the 28px pill with its inset groove, the fill/knob relationship, and that capped and `off` rungs stay named |

A new guard must be proven to fail on the unfixed tree before it is trusted (see `.agents/rules/testing.md`: a guard that passes both ways guards nothing).
