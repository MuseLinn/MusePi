---
layout: default
title: GUI design and interaction contracts
status: living
summary: Visual, interaction, motion, and liquid-glass standards for the desktop and shared client UI.
scope:
  - apps/desktop
  - packages/client-core
---

# MusePi GUI Design Specification

English | [中文](design.zh-CN.md)

> This file owns the visual, layout, motion and interaction standards for `apps/desktop` and `packages/client-core`: what the UI looks like, how it is organized, and how it moves. It states current behavior in the present tense. Decisions and their rejected alternatives live in `docs/adr/`; user-visible changes live in `CHANGELOG.musepi.md`.
>
> It does not own implementation contracts or verification workflows (`docs/gui/implementation.md`), the component and token catalog (`docs/gui/components.md`, including the glass pane contract), dialogs (`docs/gui/dialogs.md`), board and widget geometry (`docs/gui/widgets.md`), the desktop companion (`docs/gui/companion.md`), settings (`docs/gui/settings.md`), i18n (`docs/i18n.md`) or mobile (`docs/mobile-design.md`). When this file and the code disagree, the code wins and this file is corrected.

## Glossary: tree and trajectory

| Term | Refers to | Component/carrier | Notes |
|---|---|---|---|
| **Session list** | **Sessions** aggregated in the left sidebar by group/project/date/scheduled task (multi-select/pin/status marking) | `SessionTree.tsx` (file name kept from the old name; its job is a list) | Don't call it "session tree"; docs/comments say "session list" |
| **Session/message tree** | **In-session entry tree**: entry id/parentId hierarchy, fork branches, leaf navigation (the semantics of TUI `/tree`) | TUI `tree-selector.ts` + session-level `session-manager.ts`; GUI-side carrier `lib/message-tree.ts` (`buildMessageTree`) | Two data layers distinct from the "session list": the list governs "which session to pick", the message tree governs "how a session branches" |
| **Trajectory** | The current session's **event timeline**: turn grouping + Overview timeline + inspector + jumping | Right ContextPanel "Trajectory" tab (`TrajectoryView` + `TimelineOverview`) | Time-projection axis; same source as the message tree (same batch of entries) but a different projection dimension |
| **/trace (planned)** | Fusion view of message tree × trajectory in the TUI: time/cost/token columns overlaid on the tree structure | New TUI command (reuses the tree-selector data source) | `/tree` stays a pure structural projection |

**Naming rule**: in code, docs and UI copy, "session tree" may only mean the message tree (`/tree` semantics); a tree in the session sense is always the "session list"; a timeline is always the "trajectory".

## Layout

### 1.1 Principles

- **Primary task first**: identify the user's primary task and dominant action before adding copy or decoration. Establish structure through layout, spacing, alignment, typography and grouping; never use badges, dividers, nested cards or explanatory text to compensate for an unclear composition.
- **Text earns its place**: avoid unnecessary secondary labels and descriptions. Do not repeat a section title inside every card, restate one state in both a badge and a sentence, or keep guidance permanently visible when a tooltip, details view or other on-demand surface is enough.
- **Restraint preserves essentials**: input purposes, unfamiliar actions, consequential settings, errors and accessible names stay clear. Progressive disclosure is for advanced options, diagnostics and secondary metadata, not for hiding the primary action or information needed for a safe decision.
- **Polish is an acceptance criterion**: inspect the composed interface at representative widths with long and localized content, covering empty, loading, error, disabled and keyboard-focus states. Passing tests do not excuse repeated headings, unintended wrapping, alignment collisions, nested card faces or crowded controls.

### 1.2 Shell geometry

- **Three-column shell**: left session sidebar (sessions/groups/projects), middle chat column (transcript + rounded composer), right context panel (always visible). `gui-shell` is a flex row; every full-width pane (settings and page destinations) carries `flex: 1; min-width: 0`, or it collapses to content width.
- **App rail**: a destination column (`.gui-rail`, `components/AppRail.tsx`) precedes the panel slot, so collapsing the panel to zero cannot strand the user. It is a CARD on the same L1 recipe and geometry as `.gui-pane-side` (same radius, surface, top and bottom edges): a transparent strip beside a rounded panel read as leftover space, not tier one. Two widths — the 52px strip (`--gui-rail-w`, the value the header spacer subtracts) and the 208px wide rail (`--gui-rail-w-wide`) — toggled by the brand header. Wide rows show their label, collapsed rows render none, so a width change never re-wraps text. Buttons carry an accessible name; `aria-current="page"` marks the destination the panel shows; the unread dot is decorative. Destinations are data, not components. They are 首页 / 任务中心 / 看板 / 问题与拉取请求 / 能力中心 (plugin-gated) / 设置. New and search stay in the panel: they are actions. Each destination owns its left column: home the session list, settings the settings nav, board and issues fold the session sidebar, task/capability center swap in second-tier panels. `computeSettingsShellState` is the single decision point.
- **Rail footer**: the instance menu, keyboard shortcuts and remote access sit in the rail's bottom group so folding the panel or opening a page destination never removes them. `InstanceButton`'s `compact` variant keeps the full portal menu but shows only the connection dot; compact geometry matches the other rail buttons (36×36, `--radius-md`). `SessionSidebar.showFooter` disables the duplicate sidebar footer in the two-tier shell.
- **Second-tier panels**: `gui-side-panel.css` is the one surface language for home, task center and capability panels — 8px drag band, one full-width primary action, one compact search/filter row, flat named sections with no nested card faces or row hairlines, full-width hover rows with one accent for selection, and a one-line empty hint. A panel repeats neither the destination heading nor the content column's illustrated empty state. Every pane carries its own slot class; folding clips, never reflows.
- **Card geometry**: every destination's floating card (chat, welcome, right pane, terminal dock, board, tasks, issues, capability) shares one geometry. `.gui-chat-surface` carries the 8px window gutter and the card inside carries the same gutter again, so each card sits 16px from its column's left, right and bottom edges; the top edge folds the surface's invisible window gutter into the card, so cards start one 8px gutter below the header. Radius is `--radius-2xl` (16px), shadow `--gui-card-shadow`, surface `--color-surface`. `.gui-float-card` covers chat/welcome/right-pane cards and `.gui-page-card` covers page destinations. Tailwind `m-2`, `rounded-2xl` and the old single-card shadow are forbidden here.
- **Equal-height cards**: the sidebar pane is the same card as `.gui-chat-column` / `.gui-page-card`: it starts below the 48px rail/header band, mirrors the content column's gutters, and carries the same radius, shadow and surface. The strip above the card line is a window drag surface. `data-panel` alone decides which mounted pane is active and never switches `display`, or the fold is lost.
- **Window drag**: one stylesheet owns `-webkit-app-region` for the whole desktop renderer (`gui-window-drag.css`). Components declare intent with `data-gui-window-drag="band"` or `"off"`; Chromium computes the property as inherited, so a band without its own declaration is dead, and an interactive subtree needs an explicit `off`. Bands paint empty chrome; a band and `off` on the same element is a contradiction the type checker rejects (two literals of one attribute are TS17001). Portalled overlays opt out at their root. Native overlay titlebars draw over the page; each window reserves the inset its own overlay needs (macOS traffic lights, win32/linux caption buttons). Three stylesheets outside the owner declare the property because they cannot load it; the guard requires exactly those. Contract: `test/window-drag-contract.test.ts`.
- **Titlebar coexistence and hover peek**: `--gui-rail-w` is the 52px collapsed-width token; no-panel destinations hide the fold button but keep its spacer. One persistent button sits beside Sessions/New chat and keeps its rectangle; task/capability heads reserve 26px + 6px, and folding leaves one 8px rail/chat gutter. Hover opens compact destination menus (up to six items plus creation), never the full pane; grace is 140ms and Escape restores focus. Panel-bearing rail rows keep separate previews at `top: 56px`, `left: calc(--gui-rail-w + 8px)`, `z-index: 42`; empty rows show none. `lib/rail-peek.ts` owns the rail-only gate. The floating pane itself is the DOCKED card's box expressed in the keeper's coordinate space (`position: absolute`, `left: var(--gui-card-gutter)`, header+gutter top, two-gutter bottom, `z-index` for its own layer) — never viewport math: `position: fixed` plus rail-width tokens put the preview 30px left and 20px high, so hovering showed one seat and committing opened another (reported as the pane expanding left then snapping right). Asserted by `gui-probe-scenarios/left-column-transition.tsx` (`peek-vs-docked-x`, `peek-wide-rail`) and `test/rail-peek.test.ts`.
- **Session memory modes**: New-chat offers normal, group, incognito, temporary and import creation. Above the empty-state composer, workspace, mode, branch, memory and connector chips share one left-aligned, wrapping `gui-liquid-glass` row, preserving the draft. The composer keeps the shared glass edges and refraction with a transparent tint and hides its resting spotlight glow. `persistent` reads and writes long-term memory; `incognito` reads existing memory but never learns; `temporary` neither recalls nor learns. Non-persistent modes disable goal loops but keep transcript history. The choice persists in the session JSONL header and resumes with the session; New chat resets to `persistent`.
- **Sidebar motion**: the rail width animates over 320ms `--spring`; panel content keeps its expanded width so text cannot re-wrap. Both tiers use same-document view transitions under `gui-vt-left-col` (never the shared `gui-view-transition` name, which captures the composer). Panel folding uses `morphSurfaceClip`: the named panel clips from `inset(0)` to the persistent button's measured rectangle when folding, and reverses when expanding, with the button radius and `surfaceOnly` root handling. The named group is pinned to the measured rect AND declares `transform: none !important` / `animation: none !important`: the browser's own group animation translates the group toward the collapsed origin, and only an `!important` declaration outranks it, so `clip-path` stays the sole moving property (`gui-side-panel.css`, asserted mid-transition by `gui-probe-scenarios/left-column-transition.tsx`). Rapid toggles keep the latest state and stale transitions cannot clean up the active one. Hover peek animates `opacity` + `translateX(-8px)` over 140ms, and `data-peek-open` is separate from `data-panel` so the pane stays mounted through the exit. Reduced motion and unsupported View Transitions switch immediately.
- **Header notifications**: every action toast also writes a text-only entry to an in-memory history capped at 100, newest first; action callbacks are never retained and history lasts only for the application session. The bell sits in the header's trailing action group. Its accessible name includes the unread count, the badge hides at zero and caps at `99+`. Opening the shared `MenuPopup` marks all entries read; rows show relative time, with an empty state and Clear all.
- **Narrow shell**: when the window cannot fit the sidebar, the session minimum and a docked panel, the sidebar becomes an overlay drawer. The threshold is computed from those widths (`lib/sidebar-drawer.ts`), not a fixed breakpoint. Closed means hidden and inert; opening does not compress the chat column.

### 1.3 Surface conventions

- **Settings**: the settings shell reuses the main layout. The settings nav fills the sidebar slot and the content fills the chat column, topped by the 48px window-drag strip. The real sidebar and chat stay mounted underneath, so closing settings restores the workspace without a remount. The content column is centered with `--gui-settings-content-max` (840–1080px).
- **Workspace headers**: task center, boards, issues and capability center use `WorkspacePageHeader` for one leading back action, `h1`, optional description/meta/actions and an optional tab row. Pages do not reimplement title geometry or add a second trailing back action.
- **Empty state**: the welcome page is the HeroComposer with brand, greeting and hints; typing creates a session. Settings → General can replace the greeting; blank input restores the time-aware greeting. Brand, workspace, mode and suggestion seats keep built-in fallbacks so a plugin that takes one seat replaces that control instead of duplicating it. Welcome and session composers share the pointer-follow glow, which is decorative and disappears under reduced motion.
- **Message stream**: user messages are right-aligned rounded bubbles; assistant messages are full-width without bubbles. The desktop transcript passes empty role gutters so rows own the full width; those gutters remain for side sessions and rows carrying a sender badge.
- **Composer and document surfaces**: `conversation.input.left` chips share the above-input status row with connectors, and queue chips use the same leading alignment. Visual Markdown uses compact horizontal margins and a 36px toolbar. The managed browser uses real URLs for visibility, waits for renderer readiness before creating guests, and completes close on target detach. HTML previews resolve relative resources against the current file without weakening the sandbox.
- **Feature surfaces**: the connection manager, marketplace, plugin/extensions control center, issue/PR workspace, task calendar, session map and trajectory keep their own contracts in `docs/gui/implementation.md`, `docs/gui/settings.md` and the owning component tests. This file only fixes the shared layout, material and interaction rules they must follow.

## Design tokens and theme

- **Three orthogonal axes**: the DOM carries resolved values — `data-theme` (light/dark), `data-accent` (accent preset), `data-ui-theme` (independent UI preset). There is no "system" value at the DOM layer.
- **Dark text contrast**: each dark preset derives text lightness from its own surface lightness rather than one shared floor, so body, secondary and faint text clear WCAG AA (≥ 4.5:1) on all four surfaces, including floating overlays. Light themes are unchanged. Contract: `test/theme-contrast.test.ts`.
- **Density**: `--gui-density` is a unitless factor (`1`, `0.85`); CSS uses `calc(32px * var(--gui-density, 1))`. Touch controls keep a 44px minimum target.
- **Geometry and layers**: spacing, control sizes and the `--z-dropdown` through `--z-tooltip` ladder live in `tokens.css`. Semantic text aliases resolve to the foreground hierarchy. Component-local stacking and decorative art colors may stay local when they do not escape their container. `scripts/check-css-tokens.ts` checks that semantic color references are defined.
- **Radii**: the six-step ladder is `xs 2 / sm 4 / md 6 / lg 8 / xl 12 / 2xl 16`, plus `--radius-full` for pills and circles. Concentric rule: child radius = parent radius − parent padding (16−4→12−4→8−2→6). Literal px radii are banned in authored CSS; `scripts/check-radius-tokens.ts` runs in `check:tools`. Cards and panels sit at `lg`, dialogs and popovers at `xl`, fullscreen sheets at `2xl`. Cards keep `border: 1px solid var(--border)` and a surface fill.
- **Fonts**: the UI defaults to a serif face plus bundled Maple Mono NF CN for monospace; variable Inter/JetBrains Mono come from `@fontsource-variable/*`. Code-block size follows `--gui-code-size`.
- **Glass**: `gui-vibrancy` plus `--gui-glass-overlay` opacity; turning transparency off makes the overlay 100% and covers every semi-transparent rule. Floating panes use the one `gui-liquid-glass` material (tint, lit bands, dark sides, outer hairline, 18px lift) documented in `docs/gui/components.md` §Glass pane. The L1/L2/L3 card ladder and the dialog material stay in `docs/gui/components.md`; accent changes never recolor the glass ladder.
- **Theme-native accent**: every `UiThemeId` supplies `--theme-hue`; `data-accent="theme"` resolves the whole `--accent` family from that hue plus the scheme's lightness and ink. Brand, mono, ocean, jade and custom hex remain explicit overrides. Card fills, hairlines, rims, hover states and transcript fade bands derive from the active theme's `--bg-*` / `--fg`, never a literal hue. Contract: `test/theme-palette.test.ts`.
- **Progressive blur**: transcript edge bands stack three backdrop layers (2px full band, 6px inner 62%, 14px inner 34%, each masked shorter) so blur strength grows toward the edge instead of painting an opaque slab. The head and bands share `--gui-card-surface-veil`, so the surface stays continuous. `@supports not (backdrop-filter)` restores the opaque ramp. Contract: `test/progressive-blur-dock.test.ts`.

## Motion

| Scenario | Component | Mechanism |
|---|---|---|
| Conditional block (visibility follows another option) | `<Reveal open>` (`components/Reveal.tsx`) | Collapse height over 240ms `cubic-bezier(0.22,1,0.36,1)` plus a 160ms fade-in; closed state is `aria-hidden` + `inert`; the node stays mounted (destroy-on-close uses `HeightMorph`) |
| Mounted block changes height (tab switch, list growth) | `<HeightMorph morphKey>` (`components/HeightMorph.tsx`) | Capture the old height, commit the new content, transition the height, then settle `auto`; the same 160ms fade restarts per key; clip with `overflow: hidden` during the morph or the new content fills instantly and only box edges appear to move; skip pinning when the height is unchanged so the scrollbar does not vanish |

- **HeightMorph rules**: children render directly into the ref-carrying outer element, never an intermediate wrapper — callers pass their own layout classes, and a wrapper becomes the grid's only child. The morph is driven by the shared JS spring (`client-core/lib/spring-motion`), not a CSS transition: a bezier is a function of time and cannot express both overshoot and settle time. The overshoot shrinks with the height delta and is capped in pixels (2–12px). Release the pin when the spring converges, not at its hard cap.
- **Forbidden**: collapsing via `grid-template-rows: 0fr↔1fr` (Chromium's one-way animation behavior, documented in `useCollapse`). Settings-section switching is a fixed-height scroll container; HeightMorph contributes only the fade.
- **Timing**: height/morph 240ms `cubic-bezier(0.22,1,0.36,1)`; fades 160ms ease; KITT sweep 1.7s with the same easing, alternate; control states 120–140ms `ease`. Application sites: settings conditional items, model tabs, provider-grid items, settings section switching.

### Sent bubble arrival

A sent prompt lands as itself: the bubble that appears in the transcript performs the transition, and nothing travels across the screen.

- **One short entrance.** A user row that appears after the transcript's first paint carries `data-enter` for one animation: 240ms, a 6px rise and a fade from 0 to 1 on `cubic-bezier(0.22, 0.61, 0.36, 1)`. It ends on the row's ordinary state, so nothing is retained once it settles.
- **Only new rows.** The transcript diffs row keys against the previous render. A row that scrolls back into the virtual window was already known and is not re-marked, and a session switch re-primes without animating the history.
- **Identity still matters.** `entryViewKey` keys a user row by its `requestIdentity` (`msg:<clientId>:<clientRequestId>`), the string the daemon stamps on the persisted message, so the optimistic row and the acknowledged entry are one DOM node and the entrance does not replay when the ack lands.
- **Off switches.** `prefers-reduced-motion: reduce` and `.gui-motion-off` remove the animation; the bubble simply appears.

### Verifying a change visually

`bun apps/desktop/scripts/gui-probe.ts <scenario.tsx>` renders a real component against the real stylesheets and returns a screenshot plus structured measurements; the scenario declares the measurement it expects, so a run answers "is this still right" rather than "here is a picture". Use it for any change to a component or a `gui-*.css` sheet — a box and a computed property explain a layout that a picture only shows. Procedure, scenario shape and the traps already handled live in `.agents/skills/musepi-gui-visual-probe/SKILL.md`.

### Full-surface view transitions and the off switch

`.gui-view-enter` / `.gui-view-leave` / `.gui-slot-leave` / the keeper `--enter` modifiers are the app's one full-surface transition: 300ms in, 150ms out, both animating `filter: blur()`. A blur radius change re-rasterizes the whole surface every frame, so this is the most expensive animation in the GUI — and until now it was the only one with no off switch, which also meant nobody could tell an animation stall from a layout one.

- **Both switches apply.** `.gui-motion-off` and `prefers-reduced-motion: reduce` set `animation: none` on the entering classes, and the swap becomes instant.
- **Leaving surfaces also get `opacity: 0`.** The leave keyframes end at opacity 0 with `fill: forwards`; removing the animation alone would leave the outgoing surface fully visible for the 150ms its JS window keeps it mounted, so the off state must state the end value.
- **A keeper never blurs.** An element that hides itself by toggling `display` restarts its animations on every reveal, so an entrance on a keeper's base class replays on each round-trip. Keeper state is preserved by keeping the DOM, not by re-playing an entrance: the settings column keeper animates nothing, and the alt-page keepers reveal with a 160ms opacity fade (`gui-keeper-reveal`). They used to share `gui-view-blur-in`, i.e. a full-column offscreen rasterization each time Settings closed. A real view entrance keeps the blur.
- **Held by** `apps/desktop/test/keeper-entrance-motion.test.ts`.

## Status transitions

State copy is a fixed slot, not a block that appears and disappears. `StatusText` (`packages/client-core/src/components/shell/StatusText.tsx`, shared CSS in `shell.css`) is the single implementation: outgoing and incoming strings share one grid cell and cross-fade at `--gui-motion-fade-out` / `--gui-motion-fade-in` (160ms) with `--gui-motion-slide-y` (6px). `gui-motion-off` and `prefers-reduced-motion` swap instantly with no leaving layer. The wrapper owns `role="status"` + `aria-live="polite"`, the leaving copy is `aria-hidden`, and `text: null` clears the line. No remount, height jump or blink.

- **One timer per state, never one cumulative timer**: entering a new state restarts its window; earlier time is not charged to the new state. Declare the budget next to the state. A phase-independent backstop may exist, but must be far longer than any single budget.
- **Three levels, one escalation path**: `normal` → `slow` → `stalled`. `slow` is informational and never names a failure, guesses a cause or shows recovery controls. Only `stalled` may say the daemon is stuck and offer Export diagnostics / Restart. A normal wait must never read as an error.
- **Copy describes the current state, not the user's patience**: status lines report what is running; exception lines report what stopped. A cumulative clock must not turn a progressing operation into a diagnosis.

**Startup splash** (`StartupSplash.tsx` / `useBootStatus`) is the reference application: `probe` / `spawn` / `gate` / `connect` each own a budget (`BOOT_TIMINGS.budgets`: 8s / 20s / 15s / 8s); both thresholds reset on every phase change; a phase stalled past `budget + 15s`, or a boot past 60s, escalates to `stalled`. Phase and notice are two `StatusText` slots in a fixed-width centered column, so a normal multi-second version gate shows only its phase and later the informational note.

## The transcript's tail row

While a turn runs and has not answered yet, the row that stands where the reply will land is `TailPresence` (`packages/client-core/src/components/transcript/TailPresence.tsx`, styles in `transcript.css`): the agent's mark, what it is doing right now, and the turn's elapsed time. It replaces the bare ticker in that slot, so the same anchor now also says what the work is. It is the single implementation; a second copy of this row is a defect.

- **The glyphs never move.** The sheen is a soft-edged mask window that sweeps one way while the bright copy inside it counter-translates by the same amount, so on screen only the light travels. Moving the bright copy alone is a marquee — that is the failure mode this design exists to avoid. The sweep spends the first 35% of its cycle moving, in `steps(12, jump-none)`, then rests: a turn that runs for minutes must not repaint the page every display frame. `background-clip: text` with an animated `background-position` keeps the glyphs still too, but repaints them every frame, so it is not used here.
- **One line, ellipsised.** This is a status reminder, not copy to read: `nowrap` + `ellipsis`, never a second line. The full wording lives in the row's `title` and in the expandable detail; the live region carries the untruncated canonical phrase, so truncation never costs a screen reader the meaning.
- **The rotation never re-announces.** Alternates rotate every 4–6 seconds, seeded per conversation so two rows on screen never switch in lockstep. The visible copy is `aria-hidden`; one live region carries the canonical phrase and is keyed by phase, so only a change of work is announced.
- **Silence is stated, not diagnosed.** Past 30s without new output the row adds 「暂无新输出」, past 90s it says how many minutes. No "stuck", no retry, no recovery control — the §3a rule applies unchanged.
- **The trace reads in three layers.** `TurnTracePanel` (`packages/client-core/src/components/transcript/TurnTracePanel.tsx`) answers "where did the time go" without a wall-clock axis: one turn total, a split bar drawn against the turn's own span (tool / model / the remainder that is queueing or waiting on a person), then the turn's rounds — one model request with the tool calls it set off, separated by a hairline. Step bars carry **magnitude, scaled to the turn's longest step**, because steps inside one turn differ by thousands of times (23ms beside five minutes) and an absolute axis renders every bar as an invisible sliver. The model id is named once and then reads as "Request" until it changes, since a mid-turn model switch is information and a repeated id is noise. Data is DERIVED from the transcript (`turn-trace.ts`, pure) — the client already holds the whole turn, so there is no RPC and no second store; the desktop supplies only the dialog shell, and the panel owns its visible title because `DialogFrame` carries an accessible label only. Untimed steps are counted and marked, never drawn at zero width.

- **A closed round still reports its failures and its tool time.** The 活动 header counts failed calls and sums the tool results' own `durationMs` ("工具耗时 42.0s", omitted under a second), because "the turn took 90s" does not say where the minutes went. Both are read from rows that recorded them: a journal written before tool timing existed contributes nothing, never a zero that would understate the total. Failed calls are also exempt from the fold's hidden span — the failure is the reason the turn went the way it did, not part of the process — so a broken step is readable without opening the round.

- **The host injects identity and detail.** `tailAvatar` and `tailDetail` come from the caller: client-core must not reach for the desktop's `AgentAvatar`, and the mobile surface and the subagent panel pass neither, degrading to the phrase and the timer. `approvals` and `paused` are host-supplied too, because the transcript does not otherwise receive them; without them those two phases are simply unreachable.

## Component and overlay patterns

> Settings rows and their controls live in [`docs/gui/settings.md`](settings.md); the
> composer's own chrome lives in [`docs/gui/composer.md`](composer.md). This section
> owns the floating layers that serve both: how a popup positions, enters, and is
> allowed to behave.

- **Context menu (unified standard component)**: all floating context menus (sessions/groups/project blocks/list items) use the `ContextMenu` component (`.gui-context-menu`, frosted glass: bg-overlay + blur(24px) saturate(180%) + layered shadows + 130ms gui-menu-in/out, portal to root) — **never invent another menu style**; items = icon + label + optional hint/divider/danger/disabled/color dot (group color picker uses the `color` attribute + `gui-dot`). Action ownership: sessions=fixed actions; groups=rename/color/delete; project blocks=open folder (the label follows the OS: Explorer/Finder/file manager), copy path, working directories, remove project (removal lives in the context menu, no separate inline delete button). Hovering a project row reveals three compact actions — edit (or promote, for an implicit row), more, and new session rooted at that project — overlaid on the count so a long name keeps its truncation budget. **Inline editing** (e.g. group rename) uses a dedicated compact class (`.gui-group-edit`: 13px/500, line-height 20px, padding 1px 4px, transparent background + accent 55% thin focus border) — the global `.gui-input` (8px padding + border ≈38px tall) makes the inline-editing state bloat and jump; forbidden for inline rename.
- **Hover-revealed row actions (one contract)**: project rows, session tabs and suggestion rows reveal trailing controls by the same rule. Pointer hover reveals; a control with `:focus-visible` (keyboard) also reveals; an explicit menu adds `data-open`. **Never `:focus-within`** — a mouse click leaves focus in the row, so the strip stays open after the pointer leaves. Controls stay in the tab order while transparent (`opacity` + `pointer-events`, not `visibility`/`display`), so keyboard users can reach them, and focusing one reveals the strip. Sibling readouts — project count, tab status dot, label padding — switch in exactly the same state set; a revealed strip must never overlap a readout that is still visible. Three consumers exist (`.gui-project-actions`, `.gui-session-tab-controls`, `.gui-suggest-row-actions`); a fourth must reuse this contract or extract the primitive, not add another variant.
- **One search field everywhere (2026-11-20)**: every list filter is the shared `SearchField` (`packages/client-core/src/components/common/`) — settings sidebar, connectors, skills (discover + installed), plugins, marketplace, session list, indexes, companion market, providers, import, file directory, PR panel and the mobile sessions sheet. Its surface comes from the `--control-*` tokens in `tokens.css` (`--control-height-field` 34px, `--control-fill`, `--control-fill-hover`, `--control-hairline`, `--control-rim`, `--control-focus-border`, `--control-focus-ring`), so a component never re-derives the fill mix, hairline, inset rim or focus ring. `size="compact"` is the 28px sidebar/menu row and `size="touch"` the 44px mobile target (16px text, pill); the surface is identical in all three. Hosts keep only layout classes (`flex-1`, margins) and any trailing affordance (clear button, spinner). A bare `gui-input` is never a search field.
- **Capability controls (2026-11-09)**: skills (discover + installed), plugins and marketplace share one tool-row recipe. Search, `GuiSelect` triggers and action buttons are 34px tall, `radius-lg`, with a recessed glass fill (`color-mix(text 4%)`), hairline border, inset rim and an accent focus ring; the primary action per pane is accent-tinted glass, never a solid colour block next to glass controls. The search field is always the same icon + input wrapper (the marketplace grid gets one too), and its focus ring uses the theme accent (`--color-accent`), never the generic `--ring` token. The tool row is not a card: it keeps the shared `.gui-liquid-glass` warp layer (the displacement filter's edge refraction — the only blur that actually samples the list scrolling under a sticky row) and drops the rest of the card skin — no fill, hairline, corners, shadow or specular rim — before sticking at the top. Content under it gets three-layer progressive-blur bands — top once the list has scrolled under the row, end until the last row is in view, so pagination is never faded — reusing `--gui-blur-progressive-*` and `--gui-card-surface-fade`. Never a full-bleed rectangular band in another tone: a flat strip reads as a mask pasted onto the page. The shared `MarketplaceGrid` is re-skinned only inside `.gui-capability-page`; other hosts keep its own token recipe.
- **Dynamic height: one tween per state change (2026-11-09)**: an expand/collapse that keeps its content mounted uses `HeightMorph` (hide/show uses `Reveal`); never drive the same height property from a staged reveal. Retargeting a running height transition every 90 ms restarts it mid-flight, so the block stops, restarts and settles repeatedly — read as jitter. Children may still stagger in with their own CSS `animationDelay` (transform/opacity/filter only); the container morph runs once to the final target. Pass `fade={false}` when the children own the enter/exit animation, so the container's 160 ms fade does not blink the still-visible items. When a list's height tracks its content, **measure the rendered rows plus padding** instead of estimating from a row-count constant: a 1–2 px estimate error makes a fully visible list scroll and paint a scrollbar. Cap the measured height (e.g. 200 px) and only then scroll.
- **Floating menus must enter in two phases (critical fix 2026-08-06)**: on mount, `ContextMenu` and `Pop` first land with **an opacity-0 no-animation class**, then on the next frame (double rAF hop) receive the `--entered`/`--pending` class starting `gui-menu-in` — `useFloatingMenu` already worked this way. Reason: **animating at mount (gui-menu-in carries transform scale) makes Chromium skip backdrop sampling on the real screen compositor, so the menu renders as plain translucency (content behind shows straight through, no frost)**; CDP screenshots (offscreen compositing) still show blur and easily mislead verification (we once misjudged "transparent-window blur totally broken" and wrongly covered every float layer with a 95% scrim — since reverted; never again). Implementation: `.gui-context-menu{opacity:0}` + `.gui-context-menu--entered{opacity:1;animation:gui-menu-in}`; Pop reuses `.gui-menu-popup--pending/--entered`; **Pop caller classes (openin/instance/header-title/overlay/creds/view/add-project/proj) must not ship their own animation** (removed; provided uniformly by --entered). Verification requires real screen screenshots (screencapture -l); CDP screenshots don't count.
- **Device codes are copy targets, not text to retype (2026-11-20)**: the GitHub consent code, the connector device grant and the CLI auth code render through one `DeviceCode` chip — it writes the code to the clipboard the moment it appears and copies again on click (the clipboard may have moved on by the time the browser tab opens), with a short 已复制 confirmation. The clipboard helper prefers Electron IPC, then `navigator.clipboard`, then the legacy DOM copy.
- **Device sign-in opens in one shape (2026-11-20)**: the dialog opens the moment 连接 is clicked — no wait for the daemon — and its first frame already has the rows the code will occupy (status line, 打开页面 action, waiting copy), so the code arrives by replacing text instead of growing the surface while the one-take animates its geometry. Two one-take leaks are closed with it: a `DialogFrame` that **mounts** already open inside a transition suppressed nothing (only the already-mounted branch did), so it ran its `pending → entered` phases inside the browser's transition and replayed `--entered` the moment the marker class left — the measured "appears, then flashes once"; and a dialog handed off inside a one-take now unmounts immediately on close instead of running its own 180ms exit under the incoming surface.
- **Command palette: rank, name sessions honestly, morph (2026-11-20)**: ⌘K results are ranked instead of deduped in arrival order. A session title hit (exact > prefix > early substring) outranks a body-only hit; body hits are weighted by the number of matching messages; and titles the daemon's content search cannot see are merged locally, so a session named after the query never waits for some message to contain it. A non-empty query also filters the command rows — suggestions that share no text with the query can no longer sit above the one session that matched. Tabs and section headings say 会话 / Sessions (the task-center name 任务 was wrong for project sessions). Tab switches morph the body height with `HeightMorph` (the height-morph standard) rather than remounting a keyed div. The command list is grouped 建议 / 面板 / 更多操作 and covers focus mode, shortcuts, import sessions and what's-new, each hidden when the host has no callback. The sidebar session search keeps its box mounted and collapses it with `Reveal` (closed = `aria-hidden` + `inert`), so opening and closing animate instead of popping.
- **Two-phase unification across all float layers (2026-08-11)**: added shared hook **`useTwoPhaseEnter(active)`** (`lib/use-two-phase-enter.ts`, returns the `--entered` suffix) — Board zoom (`gui-board-focus`)/widget tasks (`gui-task-modal`)/onboarding backdrop (`gui-onboarding-backdrop`)/⌘K command palette (`gui-palette`)/selection toolbar (`gui-select-pop`) previously did conditional-mount + played `gui-fade-in` straight on the mount frame, a §6.5 risk class (pure-opacity mild variant; failure never reproduced but violated the contract); all now wired. Accompanying: the command palette moved to **persistent mounting** (app.tsx no longer conditionally renders it; internal `visible`/`closing` state; exit plays `gui-menu-out` 130ms + backdrop fade); the selection toolbar gained proper enter/exit (`gui-select-pop-in/out`, keyframes must bake in the inline `translateX(-50%)` — transform animations override static transforms); base rules unified to `opacity:0` + `--entered{opacity:1;animation:…}` so `gui-motion-off` degrades naturally to instant appearance (no per-class motion-off listing needed). **Class-name composition trap (2026-08-11, all 5 first drafts hit it)**: the base class is the only source of fixed/centering/blur, so you must **keep the base class + append the complete BEM modifier token** — `gui-foo${entered ? " gui-foo--entered" : ""}`. Two wrong concatenations: ① `gui-foo${entered}` → only `gui-foo--entered`, base class lost → the layer falls into document flow (onboarding card observed at x=280 y=0, trailing the sidebar); ② `gui-foo --entered` (space-concatenated suffix) → the orphan `--entered` class matches no selector → forever opacity:0 invisible. Verified via CDP `getBoundingClientRect`: backdrop `position:fixed inset:0 opacity:1` + card centerDelta [0,0].
- **First-run onboarding floats centered (2026-08-11)**: ZCode two-column card floating centered — `min(1000px, calc(100vw-160px)) × min(620px, calc(100vh-160px))` (≥80px frosted margin per side, 20px radius + 24px shadow). **Absolutely not fullscreen edge-to-edge**: user feedback on the near-fullscreen attempt (40px margins) said right/top touched the app edges and it felt oversized overall; the onboarding layer must keep the surrounding frosted feathered mask clearly visible to feel "floating above the app". Card `flex column` + grid `flex:1` fills height; left-column content bottom-aligned (dots `margin-top:auto`), demo animation vertically centered in the right gradient panel. **Demo windows use a unified 280×190 size** (previously three sizes 236×168 / 244×155 / 244×120 made the right panel jump between steps; chat/settings use `justify-content:center` to vertically center content in the fixed box). The main flow has five steps: language and appearance, models, multiple sessions, voice input, and completion. The third page provides a real session-tabs switch with a linked preview. The voice-input page checks microphone permission only on request, lists every model returned by the actual STT status, and recommends SenseVoice for Chinese interfaces or Balanced for other languages on the first run. A manual replay preserves the configured model. Selection and download are separate actions: only an explicit Download starts the selected model's fetch. The page follows real progress and exposes retry; permission, device, and model failures never block Next. The completion page expands its feature overview by default and covers slash commands, context references, and voice-input operations.
- **Single-layer ownership of floating card faces (2026-08-15, ColorPicker double-paint lesson)**: `useFloatingMenu`'s `className` lands on the portal outer element — **menu-type** (proj/todo/queue/creds…) passes className and the outer element acts as the card face, so content must be flat elements without a card face; **panel-type** (quota/context/color-picker) components carry the card-face class on their root and callers **must not pass className**. The same card-face class at two layers = nested double-painted rounded frosted containers (an extra layer of rounded glass behind the content). Test: the card-face class appears exactly once in the DOM.
- **Dot-matrix brand background** (`DotMatrixMark.tsx`, behind HeroComposer, kimi-referenced enhanced edition 2026-08-06): text rasterized into a full rectangular dot matrix — faint background dots (fg 8%) + lit text dots (fg) + ~2% colored accent dots (5-color palette) with **slowly flowing HSL hue** (sin offset ±0.12, independent phase per dot) + **feathered edges** (42px smoothstep decay beyond the text bbox, radius/alpha fading with distance, no hard rectangular boundary) + **click ripples** (pointerdown spawns a wavefront expanding 0.55px/ms, radial pulse pushing/enlarging dots within a 26px band, dissipating past 900px) + breathing + mouse halo (attraction magnification/color shift on active). **i18n font adaptation**: CJK/JP/KR auto-switches font stacks (PingFang/Hiragino/Noto…). **Glyph parameters (tuned 2026-08-06)**: `gridGap 7` + `dotRadius 2.0` + weight `600` + 140px short-text ladder (>6 chars 115, >10 chars 85; CJK >4 chars 120, >8 chars 90) — measured ≈**11 columns per character** (~15% denser than the kimi reference's ~9.6 columns at 140@8); at weight 700 the M's diagonals rasterize into solid blocks (reads as a clunky square), 600 keeps the pixel staircase, the classic dot-matrix M; the `fontSize` prop can override (settings preview passes 96). The mark positions at `top: 17%` keeping the text's lower edge (≈235px) above the brand-line top (≈242px). IntersectionObserver pauses offscreen.
- **Customization & preview** (Settings → General): `musepi-gui-dotmatrix` toggle + `musepi-gui-dotmatrix-text` custom text (default MusePi, ≤24 chars, welcome page and preview linked live, event `musepi-dotmatrix-changed`); preview = a small-font instance of the same component (`fontSize={96}`) inside `.gui-dotmatrix-preview` (744×170 rounded card), **must set CSS size on the preview canvas** (`width/height: 100%`) — the component sets pixel buffers but no CSS size; unstyled, the canvas displays at buffer size (300×150×dpr), text 2× enlarged and clipped top-left by the container (the welcome canvas has `.gui-welcome-mark` inset:0 so it dodges this).


- **Companion (desktop pet)**: the mascot's identity, sizing, decoration, interaction axes, its two windows, bubbles and quick bar are owned by [`docs/gui/companion.md`](companion.md). This file keeps only the docked-orb seat inside composer chrome (§4 voice and composer entries).

## Copy and sound effects

- **i18n**: copy keys double as English fallbacks; zh translations split by domain under `guest-client/src/i18n/zh-CN/<domain>.ts` (en side `en-US/` compile-level parity, see the §i18n contract and `docs/i18n.md`); `t()` called at render points (module-level consts don't follow locale switches). Number/time formatting explicitly passes locale; relying on browser defaults is forbidden.
- **Sound effects (event-driven overhaul 2026-08-07)**: cuelume (Web Audio synthesis, 14 recipes); routed uniformly through `apps/desktop/src/lib/sfx.ts`:
  - **Per-event configuration** (opencode per-category sounds parity): 10 events (`SFX_EVENTS`) — send message / first message / message completed (agent_end, sounds only when stopReason is neither aborted nor error) / approval request / approval granted / approval denied / session switched / turn stopped / tool result / error; each event can swap voices (`soundFor`/`setSoundFor`, persisted `musepi-gui-sfx:<event>`, invalid values fall back to `DEFAULT_SFX`).
  - **Call sites use `sfxFor(event)`** (app/Composer/HeroComposer/ApprovalCard/session-store); direct `sfx(name)` remains for one-offs/previews; the master switch `musepi-gui-sound` gates everything.
  - **Message-completed hooks agent_end, not turn_end** (corrected 2026-08-07): turn_end fires on every model call (chained sounds on multi-tool tasks) and stacks with the stop sound on abort — agent_end fires once per run.
  - **Settings UI**: notifications & sound tab = one row per event (name + trigger description + default voice) + voice dropdown + ▶ preview + a 14-swatch palette grid (`ALL_SOUNDS`/`WIRED_SOUNDS`/`previewSound`); when wiring a new trigger point, update WIRED_SOUNDS and the Chinese usage copy in sync.
  - **Verification gotcha**: cuelume honors the `navigator.userActivation` browser policy gate — CDP synthetic input produces no real activation, so playback can't be automated (config read/persist is testable; playback needs real clicks).

## Animation and library choices

- **Principle: CSS first + hand-rolled hooks**. The entire existing motion system is handwritten CSS/JS (Reveal/HeightMorph/useCollapse, BorderBeam, DotMatrixMark, ThinkingOrbs, the KITT sweep, two-phase float layers, companion frame animation) — desktop GUI motion needs are "refined, restrained UI feedback"; CSS transition/keyframes suffice at zero runtime cost and natively respect `prefers-reduced-motion` (the `gui-motion-off` preference).
- **Third-party in use**: `cuelume` (sound), `lucide-react`/`lucide` (icons), `morphicons` (composer send/stop icon morph), `beautiful-mermaid` (guest-client Mermaid rendering), `@xterm/xterm` (terminal), `EmbedPDF` (PDF). **motion (formerly Framer Motion) was a dependency with zero references — removed** (2026-08-07).
- **GSAP evaluation (not adopted)**: GSAP 3 (now entirely free, all plugins included) is the industry standard for imperative timelines/ScrollTrigger/SplitText/MotionPath — but its strengths (marketing-page scroll scenes, per-character text effects, complex multi-step orchestration) aren't on the desktop GUI core path; adopting it would establish a new animation paradigm (timelines/interpolation) running parallel to the existing CSS track. **Kept as a candidate**: re-evaluate if we later do welcome-page brand-text per-character animation (SplitText-class) or complex transition orchestration.
- **Icon transitions = morphicons, hand-drawn crossfades forbidden (lesson 2026-08-14)**: any "icon A → icon B" transition (theme/accent full-screen masks, button state swaps, status cards) uses **`morphicons`** exclusively (`morphicons/react`'s `MorphIcon`, or in pure-DOM contexts `morphicons/element`'s `<morph-icon>` + `set()`/`morphTo(target, "snappy")`) — **shape morphing via Procrustes optimal rotation + polar interpolation + spring physics**. **Forbidden**: stacking two SVGs and faking a morph with opacity/rotate crossfade (misused on the 2026-08-14 theme mask; the user explicitly demanded the morphicons look; Composer/Transcript/onboarding steps are already all morphicons — the mask must match).
- **Store change notifications must emit inside the swap callback (lesson 2026-08-14)**: `setThemePreference`/`setAccentPreference` execute the switch delayed (340ms) via `withColorTransition` — **`emit()`/`emitAccent()` must live inside `withColorTransition(fn)`'s `fn`** (after preference/accent have been updated), not after the call: emitting synchronously outside broadcasts the **old value**, so `useSyncExternalStore` subscribers (settings segmented/palette buttons) read the old preference — button state **lags one click** (you clicked light, the theme switched, the button still says "follow system"; the next click displays the previous choice).
- **React Bits evaluation (source reference, no package installs)**: 140+ open-source animation components (MIT family, github.com/DavidHDev/react-bits). Consistent with our existing "borrow patterns from reference repos" workflow — candidates (copy on demand): `BlurText`/`ShinyText` (welcome brand text), `CountUp` (rolling numbers: status-bar tokens/stats), `SpotlightCard` (settings-card hover glow), `Aurora`/`Particles` (welcome-background alternatives; the existing DotMatrixMark takes priority). BorderBeam we already have self-built (referencing opencode); reactbits' version works for parameter comparison.

## Reference resources

| Resource | Used for | Notes |
|---|---|---|
| opencode (`../opencode` dev) | Session tree/header/server instances/settings v2 shape | Its three sound categories (agent/permissions/errors) were the blueprint for per-event sound configuration |
| openchamber (`../openchamber` v1.18.1) | Three-column shell/settings layout/notification templates/remote instances (SSH+port forwarding) | Primary reference for the settings page shape; message partial-selection float/save-as-image/new-session-from-answer (partial selection + save-image landed 2026-08-07; fork modal not done) |
| bitfun (`../bitfun` main) | Companion (Petdex/frame animation/mood)/SSH remote workspaces/approvals | Primary reference for desktop-pet visuals & interaction |
| clawd-on-desk (`/tmp/clawd-on-desk`, rullerzhou-afk, AGPL) | Pet floater layout/permission bubbles/status indication | **Content-driven window design reference** (analyzed 2026-08-11): fixed width + adaptive height (window width constant → no anchor clipping); bubble-stack placement priority below→side (whichever has room, right preferred)→corner; entry slides in from the pet's side (translateX 60→0 spring). The current bubble window measures its full layout before reporting its size, so entry animation cannot drive a resize feedback loop |
| kimi-code (`../kimi-code`) | Icon card-in-card 80.5%/dot-matrix brand background/provider grid | Dock visual alignment baseline |
| ZCode | Connect wizard 4 steps (SSH/Docker) | ConnectDialog step skeleton |
| `../ui-references/aicss/` | AI interface CSS recipes (thinking/code-block/comparison-table…) | Message-stream detail comparison |
| `../ui-references/cuelume/` `border-beam/` `thinking-orbs/` | Sound/beams/thinking-orbs references | Inspiration sources for self-built components |
| reactbits.dev (since 2026-08-07) | Animation-component source reference | Landed: CountUp/BlurText/ShinyText/SpotlightCard (all zero-dependency variants); candidate: glyph particle background (needs WebGL, not adopted) |

## Design gaps and follow-ups

Three gaps were logged here on 2026-08-07 and are now tracked as items 8–10 of
`docs/review/0.5.0-roadmap.md` §7. A backlog with no schedule is a work queue, not a spec:
entries belong here only once they carry a design decision.

## Design asset extension points

Built-in design assets are organized around **tokens + an override mechanism**; third-party/theme/motion packs extend by overriding tokens, never by forking components.

### Motion parameter table (gui.css `:root`)

| Token | Default | Purpose | How to override |
|---|---|---|---|
| `--spring` / `--spring-snappy` / `--spring-bouncy` | spring(300,30)/(400,34)/(320,16) linear() | All UI morph easings | Inject CSS overriding the `:root` variables |
| `--gui-motion-menu-in/out` | 130ms | Float-layer menu enter/exit | Same |
| `--gui-motion-chip` | 180ms | Chips/small elements | Same |
| `--gui-motion-fade-in/out` | 160ms | Fades | Same |
| `--gui-motion-height` / `-max` | 240ms / 480ms | Height morphs (HeightMorph, delta/6 capped) | Same |
| `--gui-motion-blur` | 280ms | Blur-type effects (BlurText) | Same |
| `--gui-motion-roll` | 240ms | Roll/page-flip type | Same |
| `--gui-motion-slide-y` / `-lg` | 6px / 10px | Translation distances | Same |
| `--gui-motion-blur-amt` / `-lg` | 8px / 24px | Blur amounts | Same |
| `--gui-ease-out` | cubic-bezier(0.22,1,0.36,1) | Height/morph easing alias | Same |

**Override mechanism**: keyframes and transitions always read tokens (`var(--gui-motion-*)`); a motion pack/theme injects a stylesheet (later-loaded wins) overriding the variables for a whole-skin swap — no keyframe edits needed. `gui-motion-off` (prefers-reduced-motion) disables globally.

### Component parameterization (customizable without forking)

- `BlurText` (`stepMs`/className), `ShinyText` (`speed`/`spread`/`shineColor`), `CountUp` (`duration`/`format`), `SlidingNumber` (`padStart`/`decimals`), `TextMorph` (`stepMs`/`durationMs`), `GuiSelect` (options/className), `SpotlightCard` (`spotlightColor`)
- Glass layers: `--gui-glass-alpha` (transparency slider) + derived `--gui-glass-overlay`; `.gui-main`/floating-card blur reads platform classes (`[data-platform="win32"]` disables the underlying blur, see the performance section)

### Intake contract for new motion components

1. Durations/offsets/blur amounts **must read tokens**; bare values forbidden (bare values = uncapturable by theme/motion packs).
2. Enter animations go two-phase (`useTwoPhaseEnter`, or `opacity:0` + next-frame `--entered`) to prevent Chromium skipping backdrop sampling.
3. Respect `gui-motion-off` (disabled state appears directly, no animation).
4. Reuse the `gui-menu-in/out` / `gui-fade-in/out` keyframes or build same-parameter ones (named `gui-<name>-in/out`).

## Dialog, keyboard and rail interactions

### Dialog animation & keyboard priority

- **DialogFrame contract**: hosts render **unconditionally** + driven by `open` (`{x && <DialogFrame/>}` conditional mounting loses the exit animation — the 180ms closing phase); prompt/confirm (`lib/prompt-dialog.tsx`) use the same two-phase enter + closing; `finish()` resolves the promise only after the exit animation completes.
- **Modals hold the keyboard**: while a DialogFrame is open, Esc is listened for on `document` in the **capture phase** → onClose (wins over handlers beneath; the composer stops swallowing Enter-to-send); focus moves into the dialog's first focusable element and restores on close; confirm boxes: Enter = confirm (focus lands on the confirm button); onboarding panels: Enter = next step (a focused input keeps its own Enter), Esc = previous step/close from the first step, panel focuses itself on open; announcement panels: Esc = close.
- **Compact dialogs**: small-content confirmation boxes use `gui-dialog--confirm` (auto size + max-width 380 + 22×24 padding) — the base `.gui-dialog` is a 600×420 settings box; desc + two buttons inside reads broken (board delete / new project / scheduled delete all tripped on this).
- **Hooks iron rule**: all hook declarations must precede **any early return** (hooks after `if (!open) return null` crash with "Rendered more hooks than during the previous render" when open toggles — AnnouncementOverlay regression, observed live).

### Floating positioning standard (finalized 2026-08-25, benchmarked against openchamber v1.20.0)

**Single-entry iron rule**: all popup float layers (menus/dropdowns/context menus/color pickers/attachment menus) must route through `components/Pop.tsx` → `lib/use-floating-menu.tsx` (the only implementation: portal to React root + global exclusivity + `gui-menu-in/out` animation). **Hand-written `position: fixed/absolute` popup floats are forbidden** — openchamber uses @base-ui/react (floating-ui popper engine internally); we hand-write the same semantics without the dependency:

- **Collision semantics (flip + shift)**: vertical = flip upward when it doesn't fit below the anchor (or more room above) (flip); horizontal = shift wholly into the viewport on left/right overflow (clamped to `[8, innerWidth − menuW − 8]`, shift never flips) — right-aligned menus pin their right edge to the anchor's right edge and nudge right to survive tight spaces instead of being truncated by window edges.
- **Two-phase measurement**: at first open the menu isn't mounted yet → estimate position at 260×300 → re-measure `offsetWidth/Height` once on the mount frame for exact repositioning (`measuredRef` guards loops); right-aligned menus therefore still land precisely on the anchor.
- **Vertical flip accounts for height**: `flipUpForBottomOverflow = r.bottom + 6 + menuH > innerHeight − 8` — tall menus hanging under low anchors flip up too; bottom overflow is never allowed.
- **Persistent floating cards (non-popups)**: fixed corner cards like the btw ask-card/badge cards must clamp themselves to the viewport (`maxWidth: calc(100vw − 48px)` + `max-height: min(60vh,520px)` + body scrolling); bare boundary-less fixed is forbidden.
- **Keyboard**: floating cards/menus must wire their Esc promises (e.g. the btw card's "Esc closes" hint ↔ onKeyDown Escape); hints and behavior must not diverge.
- **Four requirements (finalized 2026-10-18; wheel ownership 2026-11-19 / 2026-11-29)** — every floating layer must satisfy all four before merge:
  1. **Dismissable**: outside click and Escape both close it, and Escape must `preventDefault` to claim the key (an unclaimed Escape leaks into the window-level bare-Esc binding and interrupts the running turn).
  2. **Viewport-fitting**: flip/shift/max-height clamp — never off-window, always internal scroll rather than truncation.
  3. **Unclipped**: it escapes every `overflow` / `transform` / `backdrop-filter` ancestor (i.e. it portals) and is never covered by a neighbouring element.
  4. **Wheel ownership**: the floating layer owns the wheel. A scroll container under the pointer scrolls natively and stops at either edge, never forwarding to the background; a wheel over the layer's non-scrolling chrome (search field, header row, padding) drives the first scrollable container inside the layer; a layer with nothing scrollable swallows the wheel, and only a layer that documents the page (`blockPage: false`, quote cards) still forwards. The layer's own scroll container declares `overscroll-behavior: contain`.
- **"Clipped" is this component family's dominant failure, and it is not a styling mistake**: `.gui-right-rail` is a 44px card with `overflow: hidden` (a rounded card must clip, or children spill past its corners); any `position: absolute` layer drawn inside it is clipped away whole. The cause is not one component's "wrong property" but the **clipping container + absolutely-positioned child** combination, which must not exist at all. Two hard rules:
  - **The floating shell (`.gui-menu-popup`) owns position (`position/top/right/z-index/animation`); the content class owns internal layout only** (`display/gap/min-width/padding`). The shell's inline `position: fixed` is what lifts the layer out of the clipping tree. Precedent in the same family: `.gui-context-menu` / `.gui-select-menu`.
  - **A trigger docked to the window edge must open toward the space it has.** The right-edge rail's layer must use `side: "left"` (`useFloatingMenu`) and fly out leftward. Opening downward gets clamped to a sliver by the viewport shift — a second, independent defect from the clip: fixing the portal alone still leaves it unusable.
  - **A flyout's own menu card is not its room.** `side: "right"` measures against the card that owns the row (`flyoutAnchor`), never the row and never the card's `overflow`. A card clips for its rounded corners, but it is a portalled layer: counting it as the room clamped every flyout back onto the menu that opened it (`二级菜单遮挡一级菜单`), and a row anchor stops at the card's inner padding. Read the card's LAYOUT box, not `getBoundingClientRect()` — the enter keyframes scale it, so the rect answers mid-animation (188px read as 180.48px) and nothing re-measures afterwards. Flip to the card's left side when the right has no room; only a window too narrow for either side lets a flyout cover its parent.
- **Survey and scope of the hand-written rule**: [ADR 2026-11-29](../adr/2026-11-29-floating-layer-positioning.md) records the reference survey, why positioning reproduces floating-ui's flip/shift/clamp by hand, why drag sorting takes `@dnd-kit` instead, and why no call site carries a `portal` flag.

### Drag-reorder spec (2026-09-14, openchamber parity)

Every openchamber drag (14 sites: model favorites/providers, context-rail surfaces, session tabs, draft-starter chips, queued-message chips, session folders/projects, TodosSection, mobile project/session sheets) uses `@dnd-kit`. Our order-encoding drags align on the same library:

- **Dependencies**: `@dnd-kit/core@6` + `@dnd-kit/sortable@10` + `@dnd-kit/utilities@3` (`@dnd-kit/modifiers@9` as needed), installed in `apps/desktop`.
- **Sensor conventions**: visible reorder uses `PointerSensor` with `activationConstraint: { distance: 8 }` (drag starts only after ≥8px of motion, so clicks never trigger it); whole-header drag uses `MouseSensor` distance 8; when keyboard sorting matters add `KeyboardSensor` + `sortableKeyboardCoordinates`.
- **Structure**: `DndContext` (sensors + `closestCenter` + `onDragEnd`) wrapping a `SortableContext` (`verticalListSortingStrategy` / `rectSortingStrategy`); rows via `useSortable` + `CSS.Transform.toString(transform)`; the drag handle is its own `<button>` carrying `attributes`/`listeners`, never the whole row — whole-row drag hijacks clicks when the row contains buttons/inputs. **Exception**: a bare icon button (the right-rail icon) holds no nested controls and may be the activator itself — the 8px threshold keeps a click a click.
- **Completion**: onDragEnd applies `arrayMove` and writes the **whole array** back to storage (localStorage or RPC); visual-only reorder that diverges from the backing store is forbidden.
- **Disabling**: when there is ≤1 item, set `draggable={false}` / skip rendering the handle; while a search filter is active, resolve by id against the **full array** (never splice the filtered subset — hidden items would be dropped).

## Earlier landed features

The 2026-08-24 → 2026-08-26 features — right-panel rail grouping, board/widget canvas,
composer and status-line settings, win32 frosted glass, OTA update UI, bilingual docs
convention, SketchPad parity, screenshot editor, menu-row hover — keep their contracts
where they are described; the original record is
[ADR 2026-08-26](../adr/2026-08-26-landed-features.md).

## Floating status cards, overlays and the git table

- **Floating status cards** (chat top-right, ZCode 悬浮卡 parity): compact frosted launchers (git / agents / todo), 248px wide, `gui-menu-in` entrance; collapse to a slim pill (persisted `musepi-gui-status-cards`); the stack disappears entirely when empty — never decorate an idle session. Click-through opens the owning surface; cards never duplicate surface UI beyond the branch switcher.
- **Reward ticket overlay** (campaign what's-new variant): starfield sky + floating 3D-tilt ticket, layered transforms (tilt / float / entrance on separate elements — one animation owner per `transform`); CountUp on the amount; all motion dies under `gui-motion-off`/`prefers-reduced-motion`. Claim feedback couples to the completion sfx.
- **Maximized right panel** is modal: a scrim (z-840, starts below the 48px header, click restores) backs the z-850 panel — floating fixed layers (float scrollbar, tooltips) must tier BELOW the scrim or they read as panel content.
- **Git graph table** (commits tab): lane-solved SVG rail + ref badges (HEAD=home/accent, local=branch, remote=cloud/muted, tag=amber) + date/author/hash columns; hash click copies with 1.2s feedback. Session-scoped i18n keys live in the settings domain (`subject/date/author/commit column`, `load more`).

## Session and project hover cards

- **Session hover card**: hovering a session row ~350ms floats a card right of the row — title (2-line clamp), mode chip, fork source, workspace (cwd basename, full path on title), last-active + created timestamps. Architecture: rows report through a **module-level bus** (`SessionHoverCard.tsx` `reportSessionHover`/`clearSessionHover`) — no new props on the memoized `SessionRow`; the card (one instance per sidebar) looks cwd/modeId up in `sessionMeta` and **portals to document.body** (the sidebar's glass/transform ancestors would hijack fixed positioning). The card replaces the row's native `title` tooltip; scroll (capture) / row click / leave-dismiss with a 120ms cross-row grace. **Surface, type scale, row box and entrance are the shared hover-card recipe** (`.gui-hover-card` in `gui-chrome.css`, recorded with its parts and the two cards' legitimate differences in `docs/gui/components.md` → Hover cards) — this card contributes its width, its two-line title clamp and its meta line (mode chip · updated). A third hover card consumes that recipe; it does not copy six declarations.
- **需要你**: the card grew a needs-me block (288 → 360px): a marker on rows that owe the person something, and 概要 / 需要你 / 快捷回复 blocks that decide approvals in place. Records: [intent summaries](../adr/2026-11-29-session-intent-summaries.md), [the needs-me block](../adr/2026-11-29-session-hover-card-needs-you.md).
- **Fork marker is a predicate, not "has a parent" (2026-11-22)**: a session row shows the branch glyph and the hover card shows the 分叉自 … line only when the session was created by a **user fork of another session**. `isUserFork(entry)` in `SessionHoverCard.tsx` is the single rule (`parentId` present **and** neither `subagent` nor `advisor`), and `SessionList.tsx` evaluates it once per row — the glyph and the hover payload both read that one boolean, so a second copy of the rule cannot drift. The row-level `parentId` carries three different relationships: a user fork (`session.forkAt` writes `header.parentSession`), a task subagent transcript, and an advisor transcript. The latter two derive their parent from the product-directory path they live in, so their parent link is provenance/id ownership, not a fork — and both already carry their own identity mark (`gui-tree-agent` name chip / advisor chip). Badging them as forks claimed a relationship the user never made. **Nesting is unaffected**: `session.tree` and `SessionList` still place children by raw `parentId`, so advisor and subagent rows stay inside their parent's subtree; only the marker and its copy are gated. All four shapes are pinned in `test/session-fork-badge.test.tsx` (genuine fork / advisor / subagent / top-level).
- **Project hover card — a project row must show every directory it owns (2026-11-22)**: projects support multiple roots (`WorkspaceProject.root` + `additionalDirs`, up to `MAX_WORKSPACE_DIRECTORIES`), but the project row can only show one name, so "this project is spread over these folders" was invisible. Hovering a project block floats a 240px card (`.gui-project-hover-card`, `ProjectHoverCard.tsx`) listing the root plus every additional directory, the primary one marked with a chip, each row carrying the folder basename (full path on the row title) and a per-directory open action that reuses the sidebar's existing `openPathInFileManager` path; the card header carries the directory count and the project's session count (the same count the row shows). **Surface, row box and entrance are the shared hover-card recipe** — see `docs/gui/components.md` → Hover cards; this card contributes its 240px width, a single-line title, its scrollable directory list and the `--above` entrance direction. **It opens BESIDE the sidebar, aligned to the hovered row (2026-11-22)** — the placement kimicode / dsh / ds-bot use for their sidebar popovers, and what the user asked for after the first version covered the sidebar it describes. `placeProjectCard()` (`ProjectHoverCard.tsx`) puts the card's left edge one gap past the sidebar's right edge and its top level with the row; it flips to the sidebar's LEFT side only when the right side genuinely has no room, and when neither side fits it stays on the right, clamped inside the viewport — covering chat is better than covering the rail that names the project. **The card portals to `document.body` and is `position: fixed`**: the sidebar chain carries `backdrop-filter` (`.gui-main`, the pane surface), which becomes the containing block for a fixed element and re-anchors its coordinates, while an `absolute` card can only live inside the block's containing block — which is what made the first version cover the sidebar, and let `.gui-sessions-list` clip it to a few pixels. Because it leaves the block's DOM subtree, **containment moves from the DOM to explicit state**: the card cancels the block's dismiss timer on pointer enter and restarts it on leave, the block's `blur` treats a `relatedTarget` inside the card as still-inside, and the block's last control hands Tab to the card's first control while the card's first control hands Shift+Tab back (`Portal` nodes sit at the end of `body`, so native order cannot reach them). **Disclosure follows the hover contract, never `:focus-within`**: pointer hover, or keyboard focus on a control matching `:focus-visible`, opens it; the open/close decision is React state (`SessionSidebar` `projectCard`) rather than CSS, because the card contains buttons and a pointer click leaves focus inside the block, where a `:focus-within` rule could never close it. Escape and pointer/focus leave (120ms grace, so block→card movement does not flicker) close it, and so does a scroll of the session list it hangs off — but a scroll of the card's OWN list does not: that list is how the extra directories are reached (including the scroll the browser performs when focus lands on a button below the fold), so a `window` capture-phase scroll listener ignores any event whose target is inside the card. It flips above the row (`.gui-project-hover-card--above`) when the space below cannot hold it. Contracts: `test/project-hover-card.test.tsx` (state, portal, flip decision) and `test/project-hover-card-geometry.test.ts` (real-Chromium geometry and scroll widths).
- **The overflow contract applies to that card too**: `.gui-project-hover-card-list` declares `overflow-y: auto` AND `overflow-x: clip`. Declaring only the vertical axis computes the horizontal one to `auto`, so the nowrap path rows grew a horizontal scrollbar on a card whose content was complete — the user's second report, and the reason the rule below is repo-wide rather than a card patch.

**The overflow contract (2026-11-22):** a scroll container declares the axis it uses and the axis it must not use. Setting one of `overflow-x`/`overflow-y` leaves the other computing to `auto`, so a vertical list silently becomes a horizontal scroller and the first row wider than the content box grows a bar. The rule is: **one axis scrolls, the counterpart is explicit** (`hidden`/`clip`), **nowrap content ellipsizes or wraps** (never scrolls to reveal a value it already holds), and **horizontal scrolling only where it is declared and named**. `scripts/check-overflow-axis.ts` enforces the declaration half and carries the allowlist of genuine horizontal scrollers with a reason each; `docs/gui/components.md` records the contract and names the allowlist.
- **Design preset empty state** (设计稿 08 welcome parity): the welcome composer now mirrors the session composer when the design preset is armed — the same style chips row (`composer/design-styles.tsx`, shared `DesignStyleChips` + `DESIGN_STYLES`) renders above the input and picking a style writes the `design style brief update {style}` sentence in; the placeholder switches to `design empty placeholder` instead of the static base hint. The data chain behind the mode chip: daemon `session.modes`/header → view-store `mode_id` column (idempotent migration) → `session.list` → app `sessionMeta` → hover card.

## Turn rendering semantics

**架构事实（先明确，避免重复建设）**：desktop-app 的消息渲染不是自有实现，而是直接复用 guest-client 的 React `Transcript` 组件（`ChatView.tsx` 以 `@musepi/guest-client` 包引入，daemon JSON-RPC 只负责供数）。因此 M1.1/M1.2 落在共享组件上的能力——**turn header、工作段折叠、tail/hook 行折叠豁免——desktop 天然全量继承**，无需移植编码。

本章节只登记 desktop 侧的三处接线与等价物映射：

1. **model prop 接线（已落地）**：`<Transcript model={snap.state.model ? provider/id : undefined}>`（`ChatView.tsx`），与 DetailsPanel 同一 compound key 约定；render-units 语义取 turn 内最后一个 model_change，轮内切换仍显示实际产出回复的模型。缺省（无 snap）时 header 不显示模型段。
2. **审批等待反馈——等价物映射，不照搬**：guest-client 用 ApprovalCard 底部 accent 进度线；desktop 的 ApprovalCard 已有 pulse border beam（`BorderBeam`）+ 提示音，且 ChatView 有 "paused for you" wave 语义（审批 pin waiting）。设计裁决：**desktop 保持 beam/wave 现状**，进度线不跨面照搬——两个面各自已有"卡片承担进度反馈"的实现，语义同构即可，视觉允许面差。
3. **loading 收敛**：desktop Composer 无 guest 式聊天 loading pill，工作态指示走 `snap.working` 既有链路；M1.2 的抑制矩阵（审批/ask/compact 期间抑制聊天 loading）在 desktop 无对应物可抑制，记为无需移植，仅保留语义对照。

**M1.3 滚动锚定**：将落在共享 `Transcript` 组件内（现有 followKey/lockRef 机制上补 timelineScrollAnchor 语义），一处落地 guest + desktop 两面同时生效，不设 desktop 单独验收。

**液态玻璃统一（roadmap M1.10 前置说明）**：turn header/折叠段 CSS（`.tr-turn-head`/`.tr-seg` 系列）已在 guest-client transcript.css 内以液态玻璃 token（`--glass-*`）实现，desktop 随包继承同一套样式；M1.10 的全产品统一设计稿将以 guest-client tokens.css 暗色段 + desktop gui.css 液态玻璃段为双基准做映射，不动本章节组件语义。

**验收**：desktop-app `tsgo --noEmit` + biome 全绿（已达成）；人工走查：折叠态/展开态/审批等待三视图（desktop 真机 daemon 会话）。

## Turn rendering visual language

参照 ZCode v4 轮渲染单元语义（`zcode/packages/ui/src/v4/conversationTurnRenderUnits.ts`）。**设计基线**：全部视觉值取自 `packages/client-core/src/styles/tokens.css` 暗色段，禁止发明新 token；品牌 accent #d9a441 金禁止改。

**轮结构（`ConversationTurnRenderUnit` 对齐）**：

```
turn
├── turn header        轻边界：turn 序号 · 模型 · 时间 · 聚合状态(✓/进行中 + 耗时)
├── user bubble        现有 tr-user 语言
├── workSegments[]     语义折叠单元（核心新增）
│    折叠态(默认历史)  单行：chevron + 段摘要 + 工具数 + 段状态 + 段耗时
│    展开态            工具行全序列表（各自状态+耗时）
├── latestAssistantTextRow  轮尾最终正文（复制/重试/分支操作栏）
├── tail rows          重试失败 / 异步结果 / token 用量 —— 永不进折叠
└── hookInvocations    hook 行（mono 细条 + 左边线）—— 永不进折叠
```

**折叠边界规则**：① 段划分 = 原始输入 + 每条 accepted guide 各一段（ZCode `workSegments` 语义），段内保持 CLI row 全序；② 历史轮一律折叠，当前轮工作段默认展开随流式追加；③ 聚合状态取段内最差（任一 err → err；否则 running；否则 ✓），耗时为段内工具耗时之和；④ 折叠的是"工作过程"不是"信息"——latestAssistantTextRow / tail rows / hook 行 / 用户气泡，以及产出物（`widget` / `board` / `schedule_task` 卡片，工具产出的图片——内容 image 块与 `generate_image` 的 `details.images` 同一条路径）所在行一律不参与折叠，折叠关闭态与回言行只收起卡片外壳；⑤ 展开/收起 `--spring-liquid` 0.25s，chevron 旋转同步。与既有 pre-compaction 折叠（`collapseCompacted`，按时间切）独立共存。

**IRC 流量行（`irc:*`）**：每条消息一行，不并入工作段折叠。路由（`from → to`）由 `details` 组成，`content` 里的 `[IRC …]` 头与 incoming 的 `<irc>` 模板都不渲染；三种 kind 只差视觉权重——`relay`（旁观的双方流量）最轻，`incoming` 读作发给当前会话，`autoreply` 带 `auto` / `reply` 标签。同一对 agent 的连续消息共享一次路由头，正文超过 3 行截断并提供显式展开——一段往返问答不再逐条重复发言人。展开/收起复用共享 collapse morph：clamp 在开始展开时摘下、收起结束后再挂回，高度按 220ms `--spring` 过渡，不会瞬跳。


**过程行的折叠锚点**：思考块、活动/运行汇总与工具卡片共用左侧折叠字形（`.tr-round-fold-icon` / 前置 `.tv-chev`）；思考块流式输出显示「思考中」，结束后显示「思考过程 · 时长」或「思考完成」。后台完成卡改为用户侧锚定（右对齐、与用户气泡同右缘），卡片头即折叠锚点，输出/payload 可整体收起。

**运行中后台任务 HUD（`AsyncJobBar`）**：会话有运行中的 job 时，输入框上方出现一张卡片，逐行列出命令、状态点、实时时长、取消与详情入口；收起后只留「后台 Bash · N」chip。桌面端点详情打开右侧「后台任务」surface（`JobsPane`：运行/全部过滤、实时输出尾部、取消）；web / Android / 鸿蒙没有右侧面板宿主时，同一卡片就地展开详情 sheet。读数只来自 `session.jobs` / `session.jobOutput` / `session.jobsCancel`，1s 轮询且仅在文档可见时进行；没有运行中的 job 时组件不渲染，也不轮询。

**设置开关（2026-09-26 补齐，Kimi Code 桌面端 parity，入口：外观 → 聊天设置）**：

- **消息自动折叠**（默认开）：回合完成（非流式 in-flight）时该轮工作段自动收为折叠态、仅展示总结——这是 §5r 折叠的默认行为，开关控制渲染默认态（`defaultRoundFoldExpanded` 取反，纯渲染偏好，不改折叠内核）。**流式中当前轮永不收**（in-flight 轮豁免，`working` 边界同 `buildRoundFolds`）。关闭 = 已完成轮的活动摘要默认展开、逐条呈现工具过程。存储键沿用 `musepi-gui-chat-roundfold` 的反义映射（键语义仍是"默认展开"），原「活动默认展开」开关由此替换，旧设置值无缝迁移、无需新存储通道。
- **工具调用汇总**（默认开，键 `musepi-gui-chat-toolsummary`）：回合内 ≥2 次连续工具动作（toolResult / bashExecution 行，按 `classifyTranscriptRow` 的 work 口径）聚合为**一行摘要**——`读取了 N 个文件 · 编辑了 N 个文件 · 运行了 N 个命令`（按工具类别聚合计数，i18n 双档；纯函数 `round-collapse.buildToolRuns`，摘要行 `.tr-run-summary` 复用 `.tr-round-fold` 的 token 语言）。单次工具调用不汇总（自有卡片已足够）；摘要行点击展开该段的完整行序、再点收回（折叠的是过程不是信息，展开态必须可回）；流式中延伸到条目末尾的 run 保持逐条（spinner 即进度，§D），已完结的 run 照常汇总；关闭 = 现状逐条渲染工具卡。与消息自动折叠正交：折叠关闭态由 活动 头承担摘要，汇总行只在展开态/当前轮生效。

**loading 可见性（判定表）**：权限确认 pending → 聊天 loading 隐藏，由 ApprovalCard 进度线承担（2px，`--glass-border` 轨道 + accent 40% 滑块，`plslide 1.6s var(--spring-liquid)` 无限，文案"等待用户决定"）；AskUserQuestion pending → 提问卡自身承担；compact 进行中 → compaction divider 承担；goalVerifier 活跃 → verifier 卡片承担（挂接点待确认）；正常流式 → 显示；pending resolve 后恢复。

**tail/hook 行**：tail rows 保持 CLI 全序原位渲染，chip 用 `--glass-bg-strong` + inset rim；hook 行 turn-local，mono 细条 + 2px 左边线（`--glass-border`），`hook 名 · 事件 · 耗时`，hover 出详情——永不并入工作段折叠（hook 是轮的"事后审计信息"）。

**流式进行态（D）**：turn header 圆点 accent + 旋转 spinner + "进行中"，耗时 `…`；当前轮工作段 `.tr-seg--open.tr-seg--live`（`--glass-bg-strong` 底，与历史段 `--glass-bg` 区分）；进行中工具行 spinner + `…`，完成立即转 ✓ + 实际耗时；滚动锚定视口钉在 `latestAssistantTextRow` 末行；流式 caret 8px×1.1em accent 块 0.9s steps(2)。

**遗留决策点**（随实现推进裁定，未裁定前按现状执行）：① turn header 是否保留模型名段（多模型场景有用，单模型是噪声——现状：接线后缺省不显示）；② 段摘要的 i18n 模板句 vs 规则拼接；③ token 用量行 settings 开关；④ hook 行是否默认聚合 "N 个 hook · 展开"。

## Liquid-glass material and motion

> 总纲：**整个产品统一液态玻璃视觉与交互效果，动效丰富流畅，一镜到底。** 双基准：client-core `tokens.css`（web/安卓/desktop 共享渲染层，`--glass-*`/`--spring-liquid`）+ desktop-app `gui.css`（桌面壳，`--gui-motion-*`）。收敛方式是**单向映射层**而非合并词汇：desktop 壳保留 `--gui-motion-*`（motion-pack 皮肤机制是产品特性），取值与曲线锚定 client-core 玻璃语言；client-core 不引入 `--gui-motion-*`。

### 玻璃 = 四层配方（缺一不可，blur 缺席时后三层独立成立）

1. **底** `--glass-bg` / `--glass-bg-strong`（卡面 7% / 浮层 11%；亮色 55%/72%）
2. **缘** `--glass-border` + 内 rim（edge-hi 上缘高光 30% / edge-lo 下缘收 7%）——"液态"读感主要来自 rim 的 1px 高光，不是 blur
3. **泽** `--glass-sheen` 线性渐变（对角 45°，仅浮层/活动卡）
4. **影** `--glass-shadow` 双层（近环 + 远落地）

**层级表（新增组件必须按级取值，禁止跳级发明）**：L0 pane（滚动面板底/输入条：全无）/ L1 card（折叠段、消息卡、工具卡：底+缘）/ L2 float（ApprovalCard、TurnNavigator preview、回到底部钮、lightbox：强底+缘+rim+泽+近环）/ L3 overlay（对话框、GlobalPause、导览：双层全量）。

**活态**（玻璃随会话状态呼吸）：streaming/进行中 → rim 高光换 accent、底升 strong；审批等待 → 进度线（guest）/pulse beam（desktop）+ 底升 strong；冻结态回落 L1。

### 动效语言

- **曲线统一锚点**：常规变形 `--spring`（linear()）；entrance"弹入" `--spring-liquid = cubic-bezier(0.34,1.56,0.64,1)`（两面对齐到此，写进规范防漂移）；退出 `--spring-snappy`（无 overshoot）；俏皮（宠物/彩蛋）`--spring-bouncy`。
- **时长阶梯**（desktop `--gui-motion-*` 保留，取值成规范）：130ms 菜单浮层 → 160ms 淡入淡出 → 180ms chip/小件 → 240ms 高度形变/滚动 → 280ms 模糊 → 480ms 大高度形变上限；高度形变一律 delta/6 capped；位移 6px（小）/10px（大）；模糊量 8px/24px。
- **一镜到底（核心交互原则）**：场景切换不许黑场/闪白/整屏淡入淡出——共享元素持稳定 identity（data-morph-id）从原位置连续变形（desktop `morphFrame` 先例收编：单 rAF 链 translate+scale 插值）；非共享元素就地收缩/滑出（高度形变到 0 + 8px 下滑），整屏 opacity 动画禁用（系统级 overlay 除外）；会话切换（welcome→chat、chat→chat）按此执行，聊天内发送视为同场景增量；场景 morph 总长 300-420ms。
- **降级**：`gui-motion-off`/`prefers-reduced-motion` → morph 与浮层 entrance/exit 都即时完成（玻璃材质保留，材质不是动效）；`prefers-reduced-transparency`、不支持 `backdrop-filter` 与 `[data-platform="win32"]` → 浮层 blur 归零，切换不透明可读底色并保留 border/sheen/rim/shadow。

### Token 映射表（落地契约）

| 统一语义 | client-core | desktop-app |
|---|---|---|
| 玻璃底/强底 | `--glass-bg(-strong)` | `--gui-glass-alpha` 派生 overlay（对齐 7%/11% 两档） |
| 玻璃缘 | `--glass-border` | 同名对齐，否则 gui.css 引 client-core 值 |
| entrance 曲线 | `--spring-liquid` | 同名（已天然一致） |
| 淡入淡出 | 160ms ease（不新建变量） | `--gui-motion-fade-in/out` 时长语义 |
| 高度形变 | delta/6 capped | `--gui-motion-height(-max)` 同一规则 |

**纪律**：新组件先查本表与层级表；两表没有才提案新增，新增必须双面上报（更新本章）。

### 批次计划（随里程碑推进）

A（顺手带）：M2-2.10 设置面板审计对齐玻璃层级；回到底部按钮（L2 规格，已落地）。B（guest/安卓壳）：ConnectScreen→会话 morph、移动端列表↔会话 morph、composer 浮层升 L2。C（desktop 壳）：面板浮层（ContextPanel/DetailsPanel）层级审计到 L2/L3；会话切换 morph 推广到 chat→chat。D（收口）：映射表 CI lint（check-radius-tokens 先例）、双平台截图对比报告。

**验收**：映射表与层级表即本章（已合入）；逐面板收敛 biome+tsgo 全绿、无"表外" token、motion-off 无中间帧；Windows blur 缺席下与 macOS 并排截图对比可读性；动效抽查（无黑场、entrance 全走 `--spring-liquid`、时长落阶梯）。

## Title-bar architecture

> 背景：A2 批次曾在顶栏内联加入会话 tabs strip（与会话标题 pill 并排），评审认定"四不像"——tab 与标题挤在顶栏同一层级、折叠侧栏时标题 pill 与浮动控制簇重叠。本章为顶栏的最终设计约束，后续顶栏改动以本章为准。

### 设计依据（来自参考实现的实测结论）

- **openchamber**（`packages/ui/src/components/layout/TitlebarLeftControls.tsx` + `Header.tsx` renderDesktop）：浮动控制簇（侧栏开关 + ProjectActions）是 drag header 的 fixed 子节点；簇用 ResizeObserver 实测自身宽度，发布为 CSS 变量 `--oc-titlebar-controls-width`；头部内容区左侧放两个 spacer——① 红绿灯 drag inset、② no-drag carve spacer（宽 = controls-width，220ms 宽度过渡）。侧栏顶部另有 `SidebarTopBar` 预留条（drag inset + no-drag carve + drag 剩余）。
- **openchamber `sessionTabsEnabled` 默认 false**：会话 tab 是实验功能；开启时由 SessionTabsStrip **承载标题**（活动 tab 内嵌标题列，是"替换"而非"与标题并排"）。
- **zcode（zai-org/ZCode）桌面端 GUI 存在于 `packages/desktop` + `packages/ui`**（本地 `zcode/` 克隆即含，初始开源提交即有；2026-09-22 实证）：顶栏模型 = `WorkspaceHeader`（TitleSection + ActionSection 两段，**无 tab 条**；`DesktopWindowFrame` 的 `tabBar` 插槽语义是"渲染在 header 内标题**后面**"，不与标题并排）；Win/Linux 用**内联自绘窗口控制按钮**（`DesktopWindowControls`，min/max/close 在 ActionSection 最右，`[app-region:no-drag]`，最大化态经 platform 事件同步换 restore 图标）而非原生 `titleBarOverlay`；mac 避让 = 状态感知 padding 类（pl-38/48/58/66，按全屏 × 更新就绪角标取值，更新角标占红绿灯区），过渡显式限定 `transition-[padding]`（注释说明：限定 transition-property 避免非合成动画拖慢大会话 resize）；Linux 外壳 16px 圆角 + `clip-path` 合成裁切防圆角丢失 + win/linux 不透明根底（mac 才有 vibrancy 透明底）。
- 结论：**tab 若未来要做，走 openchamber 模式（tab 承载标题）或内容容器内的 tab 条（zcode tabBar 插槽同属此类），必须先出设计稿评审；顶栏本身永远不放与标题并排的 tab。** 窗口控制：维持我们的原生 `titleBarOverlay` + 150px 右避让（零维护、白得系统 snap/贴边布局）；zcode 内联自绘按钮列为已评估替代方案——若未来要主题化窗口按钮或在标题栏塞更新角标再切换。

### 我们的窗口 frame 配置（`apps/desktop/electron/main.cjs`）

主窗 `titleBarStyle: "hidden"`；macOS `trafficLightPosition: {x:16, y:17}`；Windows/Linux 用原生 `titleBarOverlay {height: 48}`（右上原生最小化/最大化/关闭，命中区约 138–150px，内容右避让取 150px）。

### 避让三件套（落地契约）

1. **左浮动簇** `.gui-float-controls--overlay`：fixed，`left: 84px`（mac，红绿灯避让）/ `16px`（win/linux），`top: 11px`，z 50，header 子节点保证 no-drag 生效。簇内容 = 侧栏开关 + openin 胶囊（自动发现/停止 + 预览 + 项目动作），对应 openchamber toggle + ProjectActionsButton。
2. **折叠 spacer** `.gui-header-spacer`：仅 `data-collapsed="true"` 时渲染宽度——win/linux `calc(var(--gui-float-controls-width, 86px) + 8px)`；mac `calc(68px + var(--gui-float-controls-width, 86px) + 8px)`（84 − 16 基础 padding + 簇宽 + 8 间隙），220ms 宽度过渡。**禁止**再用内联 `paddingLeft` 凑数（已删除的 mac 172 / win 16 hack 即为反面教材——win 折叠态 16px 让标题 pill 被浮动簇压住）。
3. **簇宽变量** `--gui-float-controls-width`：GuiHeader 内 ResizeObserver 实测簇宽发布到 `document.documentElement`。簇宽随运行态变化（devRunning 时多出预览按钮），必须实测而非常量。

右侧避让：`hasOverlay`（win/linux）时头部 `paddingRight: 150`，与 `titleBarOverlay` 命中区对齐；右侧功能簇（暂停组 → mini-chat → openin）层级与 P-tier 退避维持 §3.1 既有约定，不在顶栏加新常驻项。**2026-10-21 减法**：「终端」「board」「右侧面板」三个按钮已移出顶栏——终端开关改居会话右缘 RightRail 底部组（与面板折叠钮相邻，dsh 位置）；board 入口在侧栏菜单；右侧面板折叠仍由 RightRail 底部钮兜底。原实例按钮（本地/远程守护进程、版本、延迟、浏览器桥诊断）整块迁至侧栏底栏左侧（`InstanceButton`，状态点 + 「本地」胶囊，菜单内容不变），侧栏 footer 呈「实例在左、设置在右」两段布局。

### 会话导航回归 switcher

会话切换 = 标题 pill 的 switcher 下拉（openchamber SessionSwitcherDropdown parity：新建会话 + recent sessions，折叠侧栏时尤为关键）。`surface-tabs.tsx` 的 SurfaceTabStrip 保留——那是多实例面板的 tab，属内容容器语义，与本章不冲突。

### 验收

- 折叠侧栏：标题 pill 与 `.gui-float-controls--overlay` bounding rect 不相交（走查脚本 step 04 断言此条）。
- 展开侧栏：spacer 宽 0，头部无多余留白。
- 簇宽变化（dev server 启动出现预览按钮）后 spacer 自动跟随，无重叠帧。
- mac/win 双平台 data-platform 分支各自生效。

## Dialog motion and style

> Normative for every modal dialog / full-screen overlay in the desktop GUI. **Every value below is a codified existing value** — the §5s M1.10 ladder plus current component values; inventing new tokens, curves, or scrim recipes for dialogs is prohibited. Verified against the component inventory in `.workbuddy/tasks/2026-09-26-installer-update-dialogs.report.md` §3.3.

### Overlay selection: six surface types

| Type | Use and examples | Material | Keyboard and focus | Scrim |
|---|---|---|---|---|
| Tooltip | Shared `gui-tooltip`, `RailTooltip` | **L2 float**: strong glass fill, border, complete top/bottom rim, sheen and shadow | Never moves focus; the anchor owns `aria-describedby`; tooltip content is not an action surface | None |
| Toast | `ActionToast`, `UpdateToast`, client-core `Toasts` | **L2 float**, neutral fill with status carried by icon/accent | Non-modal; actions and close buttons are keyboard reachable; hover or focus pauses expiry, errors persist until dismissed | None |
| Alert / approval | `ApprovalCard`, blocking tool decisions | **L2 float** on the ask-card shell (`gui-ask-card`, shared `BorderBeam` pulse), semantic status colours inside | `alertdialog` semantics, no page-wide focus trap; approve/deny own activation keys; the header folds the body like an ask card | None |
| Drawer / sheet | `AgentDrawer`, `SessionsSheet`, capability drawer | **L2 float** on the container only; content rows stay paper-like | Shared modal stack: only the top layer handles Tab and Escape; closing restores a connected opener | Standard |
| Modal / palette | `DialogFrame`, `TaskModal`, board/media overlays, `CommandPalette` | **L3 overlay** with the shared glass recipe | Shared modals trap focus only at the stack top; palette focuses its input, supports arrow navigation and closes on Escape | Standard; heavy glass only for full-screen tour/system surfaces |
| Confirmation | Promise confirm, client-core `ConfirmDialog` | **L3 overlay**, compact size; `ss-card--confirm` distinguishes it from an L2 sheet | Ordinary Enter confirms; destructive Enter never confirms and starts on Cancel; Escape cancels only at the stack top | Standard |

`gui-motion-off` and `prefers-reduced-motion` remove both entrance and exit animation. `prefers-reduced-transparency`, lack of `backdrop-filter`, and Windows without blur retain border, rim, sheen and shadow over an opaque readable surface; the persistent transcript and composer never acquire overlay blur.

### Enter/exit motion ladder

| Surface | Curve | Duration | Notes |
|---|---|---|---|
| Dialog/overlay **backdrop enter** | ease (pure opacity) | **160ms** (`--gui-motion-fade-in` tier) | DialogFrame / onboarding / TaskModal / palette backdrops all 160ms |
| Dialog **card enter** | `--spring-liquid` | **240ms** (height/offset tier) | DialogFrame and TaskModal (`gui-focus-zoom 240ms`); palette keeps 130ms `gui-menu-in` — menu-floater semantics, codified exception; UpdateToast keeps its 260ms spring (non-modal floater, not a dialog card) |
| **Exit (backdrop + card)** | `--spring-snappy` | **140ms**, host stays mounted **180ms** before unmount | DialogFrame is the reference (140/180); the onboarding family (Onboarding/Announcement/Reward) is aligned to 140/180. Exceptions: UpdateToast 180ms ease-in (non-modal chip tier), palette 130ms `gui-menu-out` (menu tier) |
| GlobalPause (system-level exception) | `--spring` transition | enter 240ms / exit 320ms | full-screen takeover is the M1.10 §3.3 whole-screen-animation exception |
| Offset amplitude | — | exit slides down **4px** (small-offset sub-tier, ≤6px); enter has no translate (scale 0.94→1 carries the offset) | `gui-dialog-out` translateY(4px) stays — decision ⑥: a dialog exit "gathers", it does not travel; the ladder's 10px large-offset tier does not apply to dialogs |

### Scrim spec (two tiers only)

| Tier | Recipe | Applies to |
|---|---|---|
| **Standard scrim** | `color-mix(in oklab, var(--color-bg) 55%, transparent)` + `blur(6px)` | all DialogFrame modals, TaskModal, CommandPalette (migrated from bare black 35%, decision ⑦) |
| **Heavy-glass scrim** | bg 42-55% + `blur(24px) saturate(150%)` | only screen-takeover system/tour surfaces: Onboarding, Announcement, Reward, GlobalPause, (reserved) forced-update layer |

Judgment rule: heavy glass when the user must keep perceiving the covered content (tour, freeze); standard scrim for pure attention blocking. **A third recipe is prohibited.**

### Radius & size tiers

| Tier | Radius | Size | Applies to |
|---|---|---|---|
| compact | `--radius-xl` | max-width 380px, auto height, 22×24 padding | confirm / prompt / update decision cards (`gui-dialog--confirm`) |
| standard | `--radius-2xl` | 600×420 (`min(600px, 90vw)` × `min(420px, 80vh)`) | settings/form dialogs (`gui-dialog` base) |
| wide | `--radius-2xl` | content-defined (SaveImage 760px, palette 620px, Connect wizard, skill drawer 480px side drawer) | preview / multi-column / wizard / side drawer |
| tour | `--radius-2xl` | one centered float with ≥80px glass margin on all four sides; each card sets its own reading width: Onboarding `min(1000px, vw−160)` × `min(620px, vh−160)`, Announcement `min(680px, vw−160)` × `min(560px, vh−160)`, Reward `min(520px, vw−120)` × auto | Onboarding / Announcement / Reward |

### z-index bands

| Band | z | Contents |
|---|---|---|
| In-content floats | ≤120 | legacy container-scoped overlays (no current members) |
| Tour / system overlay | 200 / card 210 | onboarding family, GlobalPause card (GlobalPause backdrop 9999, below) |
| Non-modal floater | 900 | UpdateToast |
| Modal dialogs | **3000** | all DialogFrame modals, TaskModal (migrated from 120) |
| Command palette | **4000** | CommandPalette — must outrank every modal, since it can be summoned from inside one |
| System-level block | **9999** | GlobalPauseOverlay (and a future forced-update layer) |

New dialog-like components land **only** in the 3000/4000/9999 bands; 120/200/210/900 are legacy bands — fold them in when the component is touched. Standing exception: the onboarding family keeps 200 so its internal portal floaters (card 210) can still escape the backdrop — documented at the CSS rule in gui-widgets.css.

### Keyboard contract

1. **Only the top shared modal owns the keyboard**: Escape is claimed on `document` in the **capture phase**; lower nested modals stay open but do not handle Tab or Escape.
2. **Focus in/out**: opening moves focus to the first focusable element (prompt dialogs focus the input, destructive confirms focus Cancel); closing the top layer restores a still-connected opener, while closing a lower layer never steals focus.
3. **Ordinary confirm: Enter = confirm, Escape = cancel**; prompt inputs: Enter submits. **Destructive confirmations never confirm on Enter** — Cancel has initial focus and an explicit confirm-button activation is required; Escape still cancels at the stack top.
4. **Forced/system-level overlays swallow Escape**: GlobalPause's Escape = resume (semantically a close); a future forced-update layer ignores Escape and must swallow held Enter/Space.
5. **DialogFrame stays mounted and is driven by `open`**; prompt/confirm close defers its promise resolution until the 180ms exit finishes — restated verbatim from the AGENTS.md GUI rules as rule 5 of this spec.

### Material & degradation

- Dialog, TaskModal, palette and confirmation cards are **L3 overlay** (§5s tier table): `--glass-bg-strong` + border + complete top/bottom rim + `--glass-sheen` + `--glass-shadow`. Glass belongs to the container; card content stays paper-like.
- `gui-motion-off` / `prefers-reduced-motion` disable both entrance and exit with no intermediate frames. `prefers-reduced-transparency`, unsupported `backdrop-filter`, and Windows without blur use an opaque readable fill while retaining border, rim, sheen and shadow; scrims become opaque.

## Find bar, undo toast and command palette

Three low-risk absorptions landed together. Implementation contracts and the
toolchain traps they exposed live in `implementation.md` §45.

### Find bar (⌘F, in-conversation)

- **Placement**: absolutely positioned over the transcript's **top** edge, right-aligned
  (`.gui-find`, `gui-chat.css`) so it clears the TurnNavigator mark gutter and the native
  scrollbar on either side.
- **Hard rule — never reflows the transcript.** The bar is `position: absolute` inside
  `.gui-transcript-wrap`; a bar in normal flow would re-measure every virtual row on open.
- **Material**: §5s glass recipe, `--color-surface-raised` at 82% + `backdrop-filter`
  blur/saturate. Zero new tokens.
- **Controls**: input (autofocused + selected on open), match counter (`n/total`,
  tabular-nums, or `…` while searching, or 无结果), ↑ / ↓ / ✕. Enter → next,
  Shift+Enter → previous, Esc → close. The bar claims Esc/Enter with
  `stopPropagation` — an unclaimed Escape interrupts the running turn
  (`lib/escape-stop`).
- **Preview row**: one line, ellipsized, click = jump. It identifies the hit; it is not a
  second transcript.
- **Placement above the scroller** so the hit it reveals is never covered by it.

### Undo-action toast (archive)

- **Geometry**: the bottom-right corner, sharing one anchored column with the update
  toast (`.gui-toast-corner`, z 910) — the OTA card and undo pills stack vertically in the
  corner instead of competing for it, so they can never overlap. The corner is the single
  home for app-initiated notices; `.sh-toasts` (bottom strip, z 60) stays clear.
- **Kinds**: every toast carries a `kind` — `info` (default), `success`, `warning`, `error` — drawn as
  a leading icon with the icon and border tinted by kind while the surface stays neutral
  glass. The app-level `musepi-gui-toast` event routes into this stack instead of the top
  error banner: its detail accepts the shared toast input or a plain string, and it defaults to
  `error` to preserve the old banner semantics. Daemon-connection errors keep the top
  banner.
- **Content**: optional title, message, independently wrapping details, and an optional accent action button. L2 strong glass fill with complete top/bottom rim,
  sheen and glass shadow; 200ms enter (`translateY(8px)` → 0).
- **Replacement and capacity**: the same `dedupeKey` replaces earlier content; without one, the message is the key. At most three notices remain visible, evicting transient notices before persistent errors. A recovered source can dismiss only its own notices. These rules live in the store, not the view.
- **One shared store (2026-11-08)**: the store lives in `client-core` (`lib/action-toast.ts`) and the desktop module re-exports it, so the desktop corner and the guest bottom strip share one list, one TTL table and one capacity. Session-level daemon events (`notice`, auto retry, auto compaction) map into it through `session-notice.ts` instead of being dropped. See `notifications.md`.
- **Stack interaction (2026-11-08)**: two or more toasts stay a full-height column — a row never collapses to a sliver, because clipping a sibling hides a message the user has not read. One card is capped at a third of the window and a longer message scrolls inside it (see `notifications.md` §4). User-initiated dismissals keep the row mounted for a 180 ms exit, a self-closing toast draws a countdown ring around its close affordance that freezes while the stack is paused, and an optional cancel button runs before dismissal. Reduced motion disables the transitions and hides the ring.
- **Every archive offers undo**, including the header action that archives _and immediately leaves the session_ — the least recoverable-feeling path in the app. No confirm dialog: the archive is a localStorage list edit (`client-core/session-archive.ts`), so the reverse is synchronous and free.

### Command palette deltas

- **Reload UI** added to the panels group — every renderer-side recovery path (stale
  extension slot, derived state lost to a hot reload) bottoms out in one full reload;
  without the command the user restarts the window by hand.
- **Pasting a full session id resolves to exactly that session.** Fuzzy search cannot do
  this: an id is a long hex string that never matches a label. Such a row shows the id as
  its own subtitle so the match reads as deliberate rather than as a glitch.
- **The palette remembers its last query** across a ⌘K toggle (captured on close, re-seeded
  on open) so re-opening does not wipe a half-typed search.
## Surface keep-alive and entry invariants

- **Keep-alive rule — state that must survive a surface switch lives outside the
  pane component.** `ContextPanel`'s `renderPanelBody` mounts only the active tab's
  body, so anything in pane-local `useState` dies on a cross-surface switch. The
  inventory (audited, not assumed):
  - Terminal dock: mounts on first open, never unmounts (`ChatView` — folding is
    height 0, ptys + scrollback survive session switches).
  - Browser: the `<webview>` guest lives in the always-mounted `ManagedBrowserHost`;
    the pane is only a slot rect, so navigation/session survive panel close.
  - Chat column + sidebar across settings: `display:none` keepers, state restored
    on return (see §1 settings-shell entry).
  - Editor unsaved text: the host-owned `filePreviewBuffers` store in
    `lib/file-workspace.ts` (keyed by absolute path; save / edit-back-to-saved
    drops the entry) survives file-plugin unmounts on files→other→files. The
    Cordis plugin consumes this store and never creates a second draft owner.
    Monaco owns the editing view, not the file buffer: its own changes update
    `edit.text`, but React must never write a value back into the mounted model.
    This preserves cursor, selection, undo history, and IME composition. A new
    document is created by remounting the editor for a different path. Initial
    CRLF and final-newline state are preserved. The first file selected from a
    tree-only tab consumes that tab; a later selection from a file page's
    expanded, non-modal tree opens a separate tab and preserves the source file.
    A single click opens a replaceable preview tab; a double click pins it, and
    cross-file definition navigation opens a pinned tab. Same-file and cross-file
    definition jumps enter a per-workspace editor-location history. Header buttons
    and Alt+Left / Alt+Right move backward and forward and restore the exact cursor
    position. Ordinary cursor movement updates only the current entry; ordinary tab
    clicks create no entry. A new definition jump after going backward truncates
    forward history. History is runtime-only and clears when the workspace changes.
    Alt+F12 or Ctrl/Cmd+Shift+F10 opens an inline definition peek, and Shift+F12
    opens an inline reference peek, without changing the active file tab or location
    history. Multiple definitions or references remain navigable in the peek result
    list. The peek editor is directly editable; Ctrl/Cmd+S saves the focused result
    through the same file buffer and save path, and edits made while a save is pending
    remain dirty. Escape closes the peek. F12 retains its navigate-and-record-history
    behavior. Ctrl/Cmd+F12 navigates to implementations, and Ctrl/Cmd+Alt+F12
    navigates to type definitions; both record editor-location history. Both peek
    variants use the shared liquid-glass radius, border, sheen, blur, and shadow in
    light and dark themes; transparent result and editor surfaces reveal that material
    without changing Monaco's list geometry. F2 opens Monaco's native rename input
    and applies symbol edits across files without changing the active file tab. Every
    affected file retains its own dirty draft and saves independently; no file is
    written before its own save. Rename edits containing file-create, delete, or move
    operations are rejected as a whole. Definition peek, reference peek, rename,
    implementation, and type-definition shortcuts appear in the shortcut registry's
    fixed Editor group. Draft-cache keys normalize slash direction and Windows
    drive-letter casing, so renamed edits in unopened files survive later file reads
    and tab switches. Text is immediately editable, without a preview-to-edit
    transition. HTML switches between a full-width live preview and full-width
    Monaco rather than forcing a narrow editor/preview split. Relative stylesheets
    are read through the workspace file RPC and inlined for the opaque sandbox;
    pages importing TypeScript or JSX source modules show an explicit build-required
    notice. Markdown opens directly in a single-column visual editor with a top
    formatting toolbar; the toolbar stays on one row and moves commands that do not
    fit into an anchored More actions menu. Its source switch replaces the visual
    surface with full-width Monaco rather than a split preview. Switching modes
    preserves the current draft, while an unchanged visual document retains its
    original source. YAML Front Matter shows a notice with an immediate source-code
    action. Markdown also exports the current buffer as a real `.docx`. A constrained
    breadcrumb path scrolls horizontally. Clickable segments open an anchored,
    searchable, non-modal directory menu. Right-clicking a file row there offers
    Add to chat: the file is staged as the same atomic `@` chip a mention
    produces and its token lands after the retained selection, so the draft text
    and the selection survive and nothing is sent. The path never enters the
    draft, which is why a name containing spaces or brackets cannot break the
    token. A directory row, or a composer that cannot take the reference right
    now, disables the item and states the reason instead of failing silently.
    With the main chat and a side session both live, the reference goes to the
    composer that holds focus, else the one the user worked in last, so closing
    either one never disables the item while the other can still take it.
    The expanded file tree shares the content
    row with the editor and leaves the path row unchanged; long editor lines scroll
    horizontally instead of being rewrapped. Clicking the already-open file in that
    tree does not open another tab. Editor selections feed the full five-action
    selection toolbar, which flips below the selection when the content area has no
    room above; it must not cover the file header. Without a selection, the header
    quote action cites the whole file. Closing a dirty tab requires confirmation, and an accepted close
    discards its cached draft instead of restoring it later. Escape dismisses only
    Monaco's own hover, completion, diagnostic, definition peek, or reference peek
    overlay. PDF opens in an inline reader with thumbnails, page navigation, zoom,
    rotation, search, and external-app opening. Its toolbar stays on one row and
    moves the overflowing suffix into More actions. PDF text selections use the same
    five actions; cross-page quotes retain start and end pages, character indices,
    and per-page rectangle geometry, then restore the start page and original
    selection when clicked. The composer collapses file and conversation references
    into separate counted chips, with complete references available in a popover.
    Selection highlights remain application state and never modify the PDF.
    Word, Excel, and PowerPoint files open inline and expose the same five-action
    selection toolbar. Word paragraphs, workbook cells, and presentation text
    shapes are directly editable only when their package structure is safe for a
    targeted text write; formulas and complex or oversized workbooks stay
    read-only. PowerPoint is labeled as a text-layout preview, not a full visual
    renderer. Office drafts use the host's existing dirty indicator, tab-close
    confirmation, cross-tab buffer, header save action, and Ctrl/Cmd+S. Quotes
    retain their Word paragraph, workbook sheet/cell range, or PowerPoint
    slide/shape location; activating one restores the target surface and text
    selection, and the composer's grouped reference cards show that location.
  - NOT preserved (accepted): file-tree `scrollTop`, trajectory list scroll —
    both reset on remount; session enter tails to latest, jump-to-entry scrolls on
    demand. Do not add scroll caches without a design note.
- **Entry invariant (openchamber parity, documented only):** a surface opens only
  from the rail, the command palette, an in-content chain (jump/reveal), or a
  composer menu. No floating buttons elsewhere may deep-link a surface.
- **Escape invariant (documents existing behavior):** modals claim Escape on
  `document` capture phase (`DialogFrame`, prompt-dialog); an unclaimed Escape
  interrupts the running turn (`lib/escape-stop`); portalled menus dismiss
  themselves. New layers follow this order, they do not invent their own.
## Header session tabs

Amends §5t's "no inline tabs" principle with an OPT-IN escape hatch: the default single-session title is unchanged; enabling the setting puts the window's horizontal working set of sessions into the header as a tab strip.

- **Setting**: 外观 → 聊天 → 「多会话标签页」 (`PrefToggle`, storage `musepi-gui-session-tabs`, `"1"` = on, default off). Live via the `musepi-gui-session-tabs-changed` window event (`useSessionTabsEnabled` in `lib/session-tabs.ts`, `useSyncExternalStore` on storage + the companion event).
- **Tabs are a per-client projection**: `musepi-gui-session-tab-ids` persists ids + order as a JSON array; `musepi-gui-session-preview-tab-id` separately persists the single preview id. Titles, working/unread status and liveness resolve at render time from `sessionMeta` + the session tree. Closing a tab never deletes the session; deleting a session drops its tab and clears its preview marker.
- **Lifecycle**: a newly opened session becomes the preview and replaces the previous preview at the same index. Reopening a pinned tab never demotes it. Clicking an already-open preview, double-clicking it, or choosing「保持打开」pins it. With no existing preview, the tab appends last; the soft cap `MAX_SESSION_TABS = 10` evicts the OLDEST tab, never the one being opened. Ids whose session the client cannot resolve (`sessionMeta` miss AND tree miss) stay stored but do not render — a partially loaded session list must not destroy the working set ("ghost" ids).
- **Close semantics** (`closeTabAndActivateNeighbour` in `lib/session-tabs.ts`): closing the active tab activates its right neighbour (else left, else `null` → the caller opens a fresh draft via `startNewTask`); closing an inactive tab just removes it. Middle click closes without activating; the close button is hover-revealed so the title keeps its width.
- **Shortcuts**: `tab-next` / `tab-prev` in the shortcut registry (default ⌘Tab / ⌘⇧Tab, editable, group 会话). Per-tab ⌘1–9 direct jumps are deliberately absent in v1 — they collide with `panel-surfaces`' bare ⌘1–8.
- **Strip behavior**: dnd-kit horizontal sort (whole tab is the drag handle; 8px activation distance keeps a click a click); vertical wheel maps to horizontal scroll (Shift/Cmd-wheel and native horizontal deltas pass through); both scroller ends carry a 24px fade (`SESSION_TAB_EDGE_FADE_PX`) and the active tab auto-scrolls into view stopping short of the fades (`lib/session-tab-reveal.ts`).
- **Status**: `working` spins a small loader icon on the tab; `unread` (non-active) shows an accent dot — both derived from the same `sessionMeta`/`unreadSessions` the sidebar uses.
- **Unified tab geometry and strip scrolling**: active and inactive tabs use the same 176px width (`--gui-session-tab-w`), padding, font size and title element. Selection adds only the accent background and foreground; hover never clears them. Draft and preview titles are italic. A compact recent-sessions button outside the strip preserves new-session and recent-session navigation when the sidebar is collapsed; the non-tab title uses the same switcher menu.
- **Tab strips: equal width, scroll kept, indicator hidden (2026-11-22)**: the header strip and the right panel's `.gui-surface-tabs` obey one contract, stated once at `gui-chat.css` § Header session tabs. ① Every tab holds one fixed width (`--gui-session-tab-w` = 176px, panel `--gui-surface-tab-w` = 132px because its pane can be 260px wide), so a crowded row never squeezes titles — a long one ellipsizes inside its own tab. ② A crowded row still scrolls: `overflow-x: auto` stays, and the indicator is hidden only by `scrollbar-width: none` + `::-webkit-scrollbar { display: none }`. Hiding the track by removing the scrolling is the regression this contract prevents; a mouse wheel over the strip maps vertical travel to horizontal (`scrollTabsWithWheel`). ③ Activating a tab reveals it — the header through `lib/session-tab-reveal.ts` (stopping short of the edge fades), the panel through `scrollIntoView`. Drag reorder is unaffected: the slots keep their fixed width, so drop targets and the insertion gap keep the same geometry. The panel's fixed width lives on `max-width` because the enter/exit keyframes animate that property; a closing tab still collapses. Tests: `test/tab-strip-geometry.test.ts` (real cascade) and `test/session-tabs-strip-wheel.test.tsx`.
- **Shared menu**: the trailing「⋯」and right-click render the same `ContextMenu` items. Right-click does not activate the tab. Keep open, rename, copy ID, export, mini chat, worktree, archive, delete, close others and close all target the menu's tab id; archiving an inactive tab does not switch sessions.
- **Tests**: six session-tab/markdown test files (43 cases per locale entry: preview migration, persistence, geometry, pin gestures, shared menus, tab-mode navigation and cross-file locale/DOM isolation, including exact pre-seed locale restoration).

## PR and issue board page

The PR/issue center is a **main-view page**, not a right-panel tab (the right git panel keeps only workspace changes + commit history). The sidebar menu gains a「问题与拉取请求」entry (`git-pull-request` icon, pressed state while open) that swaps the chat column for the board page via the app's view-swap machinery — same pattern as board / scheduled / capability (chat stays mounted underneath, `ChatSurfaceShell` blur transition, `leavingView` keeps the page through the 150ms leave).

- **Pages**: `PrBoardPage.tsx` is the page chrome (header + back-to-workspace); `pr-center.tsx` owns the shared body (`PrCenter` with PR / issues subtabs, tab choice persisted under `musepi-gui-prcenter-tab`). The body uses the available width for the two-column master-detail workspace. Search and the PR/issues subtabs share one `.gui-pr-toolbar`; filters stay on a separate row with explicit leading/trailing regions instead of nested auto-margin wrapping.
- **PR subtab**: `Promise.all` of prStatus + prs + git.status + git.branches in one load. Current-branch PR card (state badge, check dots, mergeability, review decision, open/copy actions), or the create form when the branch has none (title prefilled from the branch, base pick main→master→first, remembered draft switch, push-then-create with abort on push failure, ahead-count hint); below it the repo's open PR list with per-row check dots and head→base refs.
- **Issues subtab**: `Segmented` open/closed/all filter; label chips tinted with the label's own color; comment count; click opens the issue in the system browser.
- **Search**: a query box atop the shared body filters both subtabs — title substring
  (case-insensitive) or an exact `#number`; pasting a PR/issue URL surfaces a pinned
  "open link" row above the list (`isLinkQuery` accepts http(s) only). Pure helpers
  `matchesQuery` / `isLinkQuery` live in `pr-center.tsx`, covered by `test/pr-search.test.ts`.
  i18n: `general.prSearchPlaceholder`, `general.prOpenLink`.
- **Refresh behaviour**: reloads keep rendering the previous payload while refetching;
  skeleton rows (`.gui-skeleton-row`) appear only on the very first load with nothing
  cached — a refresh never blanks the pane.
- **Daemon RPCs** (`packages/coding-agent/src/daemon/server.ts`): shared `runGh(cwd, args, timeoutMs)` helper (token injection + default 15s timeout; `exitCode === null` = gh missing). `github.prStatus` (current-branch PR; `{pr: null}` instead of an error when none), `github.issues` (open/closed/all, `--label`/`--author` filters), `github.prCreate` (title required, body defaults to title, `--draft` opt-in, 30s timeout, PR URL parsed from stdout with a URL regex), `git.push` (retries `-u origin HEAD` when the push reports no upstream).
- **Pure helpers** (`apps/desktop/src/lib/pr-status.ts`): `rollupCheckState` (FAILURE/TIMED_OUT/ACTION_REQUIRED/CANCELLED/STARTUP_FAILURE → failure; SUCCESS/SKIPPED/NEUTRAL → pass; malformed/missing → pending/null), `prVisualState` ({isDraft, state} → draft/open/merged/closed badge tier), `branchToTitle` (branch name → Title Case, separators incl. `/`). Covered by `test/pr-status.test.ts`.
- **Subtab persistence**: `musepi-gui-prcenter-tab` storage key; the PR draft checkbox persists under `musepi-gui-pr-draft`.
- **i18n** (general domain): `pr board`, `open pull requests`, `issues`, `state open/closed/all`, `no open issues`, `no pr for branch`, `pr no checks`, `pr checks passing/failing/pending`, `pr mergeable`, `pr has conflicts`, `pr review approved/changes/required`, `pr title placeholder`, `pr base branch`, `pr description`, `create as draft`, `push and create`, `pr ahead count`.
- **CSS** (`gui-workspace.css`): `gui-pr-card`, `gui-pr-meta`, `gui-pr-check(--success/--failure/--pending)` + `gui-pr-check-dot`, `gui-pr-merge--ok/--conflict`, `gui-pr-review`, `gui-pr-actions`, `gui-pr-create*` form family, `gui-issue-label`, `gui-prboard-title/body`, `gui-pr-search-row` + the reused `gui-ext-plugins-search` capsule, `gui-skeleton-row` (first-load skeleton, same recipe as `gui-cap-diag-skeleton`); badge tiers reuse `gui-changes-badge` + `gui-pr-badge--{open,draft,merged,closed}`. Radius tokens only (`--radius-xl/lg`, pills 999px).

## PR and issue board rows

The board's list rows are no longer external-browser launchers — clicking a row toggles an **inline detail preview** under the list (`PrDetail` / `IssueDetail` in `pr-center.tsx`), aligned with the reference board's "list → preview" contract:

- **Row click = toggle, never navigate**: `selectedPr` / `selectedIssue` state in each pane; the active row gets `gui-changes-row--active`; a second click collapses. External open / copy live on the detail's action row, not the list row.
- **Detail payload**: `github.prView` / `github.issueView` fetch on selection (skeleton rows while loading; transport failure surfaces `general.requestFailed`, never a fake empty). PR detail shows body (`gui-pr-detail-body`, pre-wrap, capped height), labels tinted by their own color, reviewers/assignees, the individual check list (`CheckItemList` — gh's `statusCheckRollup` is heterogeneous CheckRun/StatusContext; `checkItemState` folds either shape to success/failure/pending, capped at 20), and the shared `CommentList` (author + time + body, capped at 20). Review conclusions and line-level discussions appear as separate sections. Threads retain replies and collapsible diff hunks; a current RIGHT-side line opens a pinned file tab at that Monaco line, and its diff plus review body can be quoted to Agent. Outdated or deleted-side comments, missing current lines, and unsafe paths disable local opening without hiding the discussion or its GitHub link.
- **Row actions** (PR, open + non-draft only for merge): merge via method picker (`merge`/`squash`/`rebase`) + **two-step confirm** (first click arms `pr merge confirm`, second executes) → `github.prMerge`; close/reopen → `github.prState`; comma-separated inputs add labels / reviewers (Enter submits) → `github.prEdit`. Issues close/reopen → `github.issueState`. Every mutation refreshes both the detail and the parent list via the pane's `load`.
- **Issue filters**: label/author text inputs in the filter row (`.gui-issue-filters`, wrap on narrow) pass `--label`/`--author` straight to the existing `github.issues` RPC; the search box stays a client-side title/#number filter on top.
- **Daemon RPCs** (all gh CLI through the shared `runGh`): `github.prView`, `github.prMerge` (30s cap), `github.prState`, `github.prEdit` (label/reviewer add/remove lists, no-op when empty), `github.issueView`, `github.issueState`. All return `{ok: true}` or `{error: gh stderr}`; every handler rejects non-positive `number`. All six are in the `legacy-routes.ts` allowlist next to the existing `github.*` routes.
- **Dot-color fix**: the list-row classes `gui-pr-check-dot--{success,failure,pending}` existed in markup but had no stylesheet rules (rows rendered colourless dots); the modifier rules now live beside `gui-pr-detail` in `gui-workspace.css` and match the card's parent-selector colors.
- **i18n** (general domain, zh+en same keys): `pr merge`, `pr merge method merge/squash/rebase`, `pr merge confirm`, `pr close`, `pr reopen`, `pr reviewers`, `pr assignees`, `pr add labels placeholder`, `pr add reviewers placeholder`, `pr comments {count}`, `pr no description`, `filter by label`, `filter by author`.

## Session list rendering

The sidebar's session list re-sorted and re-grouped every session on **every** render of `SessionSidebar` — search keystrokes, context menus, hover state, and the 5s status poll each triggered a full `sortSessionTree` (recursive node rebuild + per-sibling-group sort), collapse-prune, flatten, child-count map and fork-parent lookup **per date group**. On top of that, the poll serialized the whole `session.list` payload to JSON every 5s and, when anything changed (any background session's message count), rebuilt **every** meta row object, invalidating every downstream `useMemo` in the sidebar. Fixes, in three layers:

- **Poll merge (app.tsx)**: `pollRowEquals` compares the poll-lane fields (working/live/messageCount/paused/title/timestamp/updatedAt/cwd/modeId/agentCount) against the existing row; unchanged rows keep their object identity, and when nothing changed the `sessionMeta` **map keeps its identity** so React bails out of the whole subtree. The JSON snapshot key is gone (the field comparison replaces it). The full `refreshSessions` replace still owns `status`/`model`, and the id-set drift check still forces a tree refresh.
- **List pipeline (SessionList.tsx)**: the sort/flatten/prune/child-count chain is memoized on `[nodes, sort]` / `[ordered, effectiveCollapsed]`, and the component is wrapped in `memo` — unrelated sidebar re-renders no longer re-sort any group. Rows were already memoized on primitive props; that contract is unchanged (callers must keep callbacks stable).
- **Grouping (GroupedSessionList.tsx)**: date bucketing memoized on `[nodes, locale]` (`useLocale()` subscribes for the non-reactive `t()`), component memoized like SessionList.

Non-goals (deliberate): no list virtualization (memoized rows + memoized pipelines keep per-render cost linear in visible rows; revisit only if hundreds-of-sessions profiles still hurt), no daemon-side pagination of `session.list` (the payload is small metadata; the cost was client-side re-derivation, not the RPC).

## Annotation tool

One annotation surface serves every visual host — the managed browser's live page and any HTML widget card — with the same three tools (element pick, region box, free draw) plus numbered comment pins. Picking an element in the browser used to be a separate one-shot "element picker" mode; it is gone, absorbed into the same overlay.

- **Kernel in client-core** (`packages/client-core/src/annotation/`): an injected script builds the overlay DOM inside the guest document (all classes prefixed `musepi-ann-`). The prompt text is always English regardless of UI locale. The payload contract (`contract.ts`) validates every field on arrival — a half-valid payload is dropped and the overlay torn down rather than half-applied.
- **Screenshot compositing in client-core** (`screenshot.ts`, pure canvas): the base capture is drawn first, then each shape re-stroked at the payload's own coordinates so annotations survive compression; output capped at 1600px on the long edge. The host only supplies the base raster — the browser via a new `managed-browser:capturePage` IPC, widget cards via `ToolRenderHost.rasterizeCard` (implemented in `ChatView`, background color read from computed style, pixelRatio 2).
- **Element hover morph**: the hover box transitions transform/width/height over 110ms with the shared ease-out curve when the pointer moves between elements; marquee and selected outlines stay instant. Reduced-motion users get a direct jump. This keeps target changes readable without delaying hit-testing.
- **Attachment channel**: a completed annotation dispatches `musepi-gui-attach-annotation` on its host window. `Composer` and `HeroComposer` listen, append the comment text to the draft and register the PNG through `addFiles` — the listener effect lives after `addFiles` is defined (a forward reference dies as a TDZ error), and both register through refs so the DOM listener is not torn down on every render.
- **Browser bar**: the managed browser's main row gains three glass icon buttons — 标注 (pencil), 开发者工具 (code-slash, `openDevTools()` on the webview), 外部打开 (external-link, `shell.openExternal`) — grouped as `gui-browser-tools`; the zoom trio moves into the ⋯ menu (`gui-browser-menu-zoom`). The old pick-element menu item, the picked-selector chip and the `pickElement` host export were removed.
- **Widget card entry**: `HtmlCard` hosts a floating liquid-glass button (`.gui-widget-annotate-btn`) in its top-right corner; srcdoc cards handshake over postMessage. The ContextPanel fallback panel's legacy picker is untouched.
- **Entry on every surface (2026-11-08)**: the button renders whenever the host supplies `ToolRenderHost.rasterizeCard`, and the inline tool card, the standalone widget card, and the fullscreen overlay all pass it. Capture resolves the card element at click time instead of render time, so the first paint is not missing the entry. Cancelling the overlay now reports a null result back through the same `musepi-widget-annotated` channel: the iframe's `__musepiAnnotateRunning` guard used to stay set after a cancel, which silently dropped every later click on the button.
- **Collapsed row (2026-11-08)**: the widget tool's parenthetical is the widget title, falling back to its type. It previously repeated the card label and type ("组件 · html"), and because the summary slot was `flex: 1` beside the closing paren the text stretched, leaving the paren stranded at the row's far edge.
- **One surface, in place (2026-11-08)**: with the standalone display on, the widget card replaces the tool-call row instead of rendering under it — the same payload used to be drawn twice (a folded row plus a card at the end of the message). `ToolCard` returns the shared `WidgetCard` for a successful `widget` result, so position, menu, fullscreen and annotation belong to that one card; a folded round still keeps the row visible (`round-collapse` exempts widget calls). Artifact cards (`widget`/`board`/`schedule_task`) never start collapsed, and `musepi-gui-widget-expanded` now only applies to the inline card shown when the standalone display is off.
- **Fullscreen flight and panel-toggle hover (2026-11-08)**: opening a widget fullscreen measures the card's rect and flies the panel from it (`computeMorph` + WAAPI, `MORPH_MS`), closing flies it back into the card's re-measured rect before unmounting; reduced motion skips both. While the panel is in flight its content layer is blurred and stops taking pointer hits, so the compositor scales one raster instead of relaying out text and the frame at every intermediate size. The three panel toggles now each read for themselves: the title bar keeps panel-close/open, the right rail uses the mirrored panel glyph instead of a chevron, and the session info card shows an info glyph. All of them morph between expand and collapse and share one hover rule: `data-collapsed` picks the nudge direction (left rail: left when open, right when closed; the right rail mirrors it), hover/focus shifts the glyph, press adds a small scale, and `gui-motion-off` drops the transform. A folded "More (N)" row is a full-width text row, never a 20px icon button.
- **Toolbar row and remembered height (2026-11-08)**: the annotation entry lives in the card's own action cluster (`WidgetHeadActionsSlot`): a face portals its button into the head so it shares one row with copy, menu and fullscreen, and toggles between a pencil and a close through `MorphIcon`. Only a host without a card head (board canvas, HTML export) keeps the entry on its own row above the page (`.gui-widget-html-tools`), and that row keeps its height whether or not the button shows. The entry is a 22px ghost icon, revealed on card hover and by keyboard focus and always visible to touch. The frame's measured height is remembered per page in a bounded map keyed by a hash of the page bytes, so a virtualized transcript that unmounts and remounts a card restores its size instead of growing again from the 320px floor. The card itself stretches to the message column (`.tr-widget-inplace`): as a flex-column child with `align-items: flex-start` its cross size used to be the title's max-content, which left the frame at its 300px intrinsic width. The overlay now reaches the frame through an injected inline `<script>`: the renderer's CSP allows `'unsafe-inline'` but not `'unsafe-eval'`, a srcdoc frame inherits that policy, and the previous `eval` was blocked silently — the button reported a null result instead of opening. The injected source must be a bare expression: it used to carry its own trailing semicolon, so wrapping it made a parse error the frame reported as "overlay did not start".
- **Frame lifecycle and interaction (2026-11-08)**: the frame stays at `opacity: 0` until its first load or size report, so a remount under a dark theme no longer flashes a white canvas at the remembered height. The page takes its content height (48px floor, 20000px cap) — the boot style no longer sets `height: 100%` on html/body, which had made the reported height circular — and its root font size follows the chat body, with `--page-rem` updated alongside so kit styles and rem markup agree. A focused frame keeps every key, so the bootstrap forwards Cmd/Ctrl chords it did not handle (never copy/select-all/undo, never inside its own fields) and the host replays them on the frame element; the bootstrap also reports a wheel or swipe its own scrollers left alone, and the host replays it so the chat scrolls around the page. A page that asks for a choice (`awaitAnswer`) keeps a "Waiting for your choice" line beneath it until the face submits.
- **i18n**: `annotation.*` (13 keys) + `tools.browserDevTools` in the tools domain, zh/en.

Structured quote contexts, session subtree collapse, session read state, and role/fallback thinking levels are specified in **`docs/gui/context-and-session.md`**. That document also replaces the older attachment-channel description: annotations stage display contexts rather than inserting raw prompt text into the draft.

## Message attachment cards

- A non-image attachment travels as a reference line, `[Attachment] blob://<hash> (name)`, which is how the model addresses the bytes. The transcript strips those lines **for display only** — stored text and the prompt stay byte-identical — and renders a row of file cards instead: extension badge, name, size from `attachment.stat`, preview, copy reference. `[Attachment:name]` (a mention with no address) has no card and stays inline.
- Preview pages through `attachment.get` in 8 MiB slices. Content whose first bytes contain NUL, or that fails UTF-8 decoding, is reported as binary rather than decoded; a host-provided `save` turns that state into a save action.
- The capability is optional (`ToolRenderHost.attachment`: stat/read/save). Without it the cards still render and the preview action is absent, so guests and HTML exports never crash.
- The phone and browser guest composer attaches files over the same RPC: `attachment.put` up to 8 MiB, `attachment.begin/chunk/commit` in 3 MiB slots above that. A remote client cannot use `attachment.putFile` — the path lives on the device, not on the daemon host.

## Browser agent control

- **Control surface**: while the agent drives the visible managed tab, an accent ring frames the page and a bottom liquid-glass capsule shows the current action, elapsed control time and a **Take over** button. The ring is not decoration: a pointer blocker fills it, so clicks, double-clicks, context menus and drags stop there instead of acting on a page the agent is operating. A refused interaction answers on the capsule itself — ring and capsule turn to the danger tone, the capsule shakes once, and its second line reads **The agent is driving this page — take over to click** for 1.4s before returning to the live action. Scrolling and typing stay free: reading the page is passive, and keyboard input on an agent-driven tab already performs the handoff in the main process. Work on a background tab shows the same capsule with **Agent is using the browser** and a **View agent tab** action instead of drawing a ring over the current page, and blocks nothing — that page is the user's. The ring never moves, hides or reparents the webview. Action changes use a polite live region, but the once-per-second clock is visual-only. Narrow containers collapse secondary text, and reduced-motion mode removes entrance and exit movement as well as the shake (the danger tone stays). Takeover is an ownership handoff, not a turn stop: the capsule disappears, the tab belongs to the user, and the next agent command on it fails with a readable reason, so the agent can wait for the user instead of fighting the pointer. The handed-over tab keeps a "You control this tab / Hand back" pill instead of the agent capsule; handing it back is the only way the agent regains it (nothing resumes on its own).
- **Takeover**: the button hands the existing page to the user and settles the agent's in-flight command on that tab; the turn continues. It must not close the agent tab, reload the document or discard login/DOM state. A later prompt starts a new automation turn; there is no fake pause/resume protocol.
- **Viewport toolbar**: device preset, numeric width/height, display scale and outer background live in one row. Display scale (`fit` or 25–200%) changes presentation only; page zoom remains the independent per-tab WebContents setting, and device emulation owns layout dimensions and UA identity. Enlarged frames scroll instead of clipping. Background choices affect only the frame and letterbox, never the page's own colors.
- **Operation transcript**: browser cards render the same cumulative high-level operations during streaming and after reload, including observation counts, targets, failures and screenshots. Consecutive calls summarize pages and the two most frequent action categories, with remaining failures and recovered retries folded into separate counts. Expanded rows retain every original call; equivalent failed operations count as recovered only after a later success with the same agent, tab, normalized run input and operation target.
- **Action outcomes**: a visual-point inspection that finds only nearby interactive candidates says **No click performed** and lists those candidates without presenting them as a clicked target. Element-text cards retain scope and snapshot identity, and the panel-activation card shows authoritative panel visibility without implying a tab switch. These states use the existing compact rows and progressive raw-data disclosure rather than adding another card hierarchy.
- **Material**: the capsule uses `.gui-liquid-glass`, glass rim/sheen/shadow and a 190ms entrance. Settling an operation keeps the last activity visible for a 180ms fade/slide exit before unmounting. The takeover button becomes a single in-flight pause state until cancellation settles, preventing duplicate requests. The global overlay token supplies the opaque fallback when glass is disabled; no second theme or blur switch is introduced.

## Working-tail reservation and panel clearance

Two fixes for "the newest message ends up under the floating composer", one while working, one from the ask card.

- **Working tail** (`ChatView.tsx` tail spacer): while the session works, the reserved band stops tracking the growth allowance and instead reserves `max(--chat-composer-tail-inset, --chat-composer-inset + 8px)` — the gap between the composer glass and the last row is exactly the floating gap again. The strip (working status / live-end fade) lives in that gap; without the max, a composer that had grown into the allowance (queued message, working strip) kept the last line under the glass for the whole turn.
- **Floating-panel clearance** (`lib/composer-inset-readers.ts`): the ask card above the composer is `position: absolute; bottom: calc(100% + 4px)` — its height never enters the wrap's ResizeObserver measurement, so without an extra channel it covered the last rows whenever it was up. The panel publishes `ceil(height + 4px)` as `--chat-floating-panel-clearance` while mounted (ResizeObserver on the panel, withdraw on unmount); the tail spacer and the end-fade band add the variable. Both channels are written onto the reader leaves, never the column (a custom property on the column restyles every virtualized row).
- **Jump-to-bottom clearance**: the button adds the same measured composer inset and floating-panel clearance, plus a 24px safe gap. It therefore stays above the full composer stack as the textarea, attachment/quote cards and stats row change height. The working strip needs no separate `--chat-status-row-clearance` because it is a child of the measured wrap.

## Connectors in the work-status panel

Connectors get a second host beside the composer-above capsule, and the welcome (no-session) composer can now select them too.

- **Two hosts coexist**: the composer-above capsule (chat) and the welcome dock capsule are unchanged; the work-status card (StatusCards) gains a connectors section between git and agents, reusing the connector-row label + checkbox + transport + status-dot markup. `useConnectors(rpc, sessionId, cwd)` resolves the snapshot by sessionId first, falling back to a pure-cwd query — the daemon's `connectorsSnapshotForCwd` builds/uses the per-cwd MCP manager on the same code path as session creation.
- **Empty-state (pending) adoption**: with no sessionId there is nothing to persist a selection to, so `setSelection` in that state writes a per-cwd entry to localStorage (`musepi-gui-connectors-pending`) and updates the snapshot optimistically. When a sessionId materializes (draft → live), the hook replays the pending entry through `connectors.setSelected` verbatim (a stored `null` means "all servers") and clears it. Edge case, accepted: choices made before the first message may not apply to the tool list of that very first turn.
- **Selection source of truth**: `selected` is read only when a sessionId exists; the cwd fallback snapshot carries selection state from the session-scoped store and never invents one.
- **Expanded-panel head reservation** (`ChatView.tsx`): the status card is absolutely pinned to the transcript's top-right, so its expanded panel used to cover the newest message rows on the right edge. When the panel expands, a spacer of `46px (card top offset) + measured panel height + 8px` is inserted at the top of the transcript scroller (ResizeObserver on the static wrapper), and withdrawn when it collapses back to the capsule — collapsed reserves nothing, so the steady state keeps full width. Scroll-under content is accepted (same nature as any overlay panel).

## Liquid-glass edge refraction

Frosted glass blurs the backdrop; liquid glass bends its rim. Shared `liquid-glass.css` and `lib/liquid-glass.ts` serve desktop cards and Android/PWA tabs. HarmonyOS tabs stay native.

- **Warp layer**: a real child (`.gui-liquid-glass-warp`, inserted by `packages/client-core/src/lib/liquid-glass.ts`, z-index −1 under the pane's `isolation: isolate`) holds a frost box 2×blur larger than the pane, and the warp's `overflow: hidden` + the pane's measured radius clip it — Chromium under-blurs the far edges of the box carrying the blur; `clip-path` does not clip a backdrop-filter's output. The pane keeps its tint and rim; the isolation is load-bearing, since a negative-z layer without it paints behind the page backdrop.
- **Displacement filter**: `ensureLiquidGlass()` gives each pane its own filter — `feImage` (a `data:` URL; percentage sizes and fragment references render nothing) → `feDisplacementMap`, region equal to the layer. Maps are rasterised per (size, radius, blur) on a SQUARE 256×256 canvas (Chromium drops a non-square `feImage`), cached, and decoded before use. `ResizeObserver` refreshes them; hidden panes are filtered on first layout.
- **Rim highlight**: `::after` paints the lit edges as inset shadows (2 px band + soft spill), which follow the border-radius through the corner arcs; the rectangular gradients they replaced were cut off at the arc and read as detached from the boundary.
- **Safety gate**: the warp applies only on a pane carrying `data-lg-filter`, armed after measurement; without it the panes render as plain frosted glass.

## Transcript tail reservation and edge fades

The floating composer's reservation only protects the last row if the reserved band is part of the scroll content.

- **Root cause**: `gui-chat-tail-spacer` was a sibling BELOW `.gui-transcript` (the scroller), not a child of it. The scroller's scrollHeight never included the reservation, so pinning the transcript to the bottom put the last row flush at the scroller's bottom edge — directly under the floating composer — and the out-of-flow spacer merely overflowed the wrap. Any re-pin (resize, new session, layout switch) re-exposed it; leaving and returning to a session happened to land on a usable position, which made the bug read as flaky.
- **Fix**: the spacer moved inside `.gui-transcript`, right after `</CodeHighlightProvider>`. The reader-channel contract is unchanged (`registerComposerInsetReader`; `--chat-composer-tail-inset` + `--chat-floating-panel-clearance`; the §5ae working/rest formulas still drive its height).
- **Edge fade bands replace the scroller mask**: the transcript's edge fades used to be a `mask-image` ON `.gui-transcript`, which (a) recomposited the whole transcript on the GPU every frame it scrolled or grew, and (b) could never track the composer — the measured `--chat-composer-inset` is written onto registered reader leaves only, so the mask's `--chat-tail-fade` always fell back to 32px and sliced the newest line's bottom edge while streaming (a 96px mask band against the 80px reserved gap). Now two absolutely-positioned later siblings of the scroller (`.gui-chat-fade--top` / `.gui-chat-fade--end`) paint the fades in `--color-surface`, the only thing behind the scroller. The end band is a second registered reader: the composer observer writes the inset onto it directly. At rest the band ramps over `inset + clearance + 24px` (rows dissolve into the surface as they slide under the glass); with `data-live-tail` the ramp collapses to 8px and the band covers the composer zone solid, so no ghost row bleeds through the glass while the newest line streams. The top band shows on `[data-top-scroll="true"]`, same attribute contract as the mask it replaces.
- **Stacking**: the bands sit at `z-index: 1` under every floating control — turn rail (20), surface switcher (30), message-tree toggle/panel (20/40), the sticky jump-to-bottom (5), and the recap row (now explicitly `z-index: 3`, without it the always-on end band painted over the absolute-positioned recap).
- **Test**: `floating-composer.test.ts` "fades the transcript's end with a band fed by the composer inset" asserts via computed style that the band is shallow (solid edge) while `data-live-tail` and deep (full ramp) at rest, and that the top band defaults to `display: none`.

## Settings-shell edge cases

- **Collapsed settings nav (≤900px)**: the nav column folds to a 64px icon rail together with the sidebar slot (one media query owns both widths — splitting them is how they drifted). The search box must not be squeezed into a magnifier-plus-sliver: `SettingsNav` mirrors the breakpoint with a `matchMedia` hook and swaps the inline `<label>` search for a centered magnifier button; clicking it opens a React-rendered floating panel (input + live-filtered section list with its own label/group styles, since the rail hides `.gui-settings-nav-label` / `.gui-settings-nav-group`), dismissed by outside pointer-down or Escape. A CSS-only `:focus-within` drop was tried and abandoned: clicking the icon never reliably focused the hidden input.
- **The sidebar's width drag handle hides with its pane**: settings keep the session sidebar mounted (display:none). The `.gui-resize-x--side` handle used to keep rendering while hidden, leaving a full-height hairline across the settings page at `left: sideWidth - 3`. The handle now mounts only when the sidebar is actually visible.
- **Array chip editor ownership**: declared-membership array settings render as chips. Two rules keep them usable: (a) the chip container is a dedicated `.gui-settings-chips` class — NOT utility classes — so chips keep natural width in every build (the segmented control's `flex: 1` on `.gui-seg-btn` otherwise stretches every chip to an equal row share; a ~50-candidate list like the image URL backends degenerated to one character per chip); (b) more than 8 candidates collapses to selected-chips + one "Add" dropdown — a priority chain instead of a chip cloud. Ordered lists keep ←/→ move buttons on selected chips only.
- **Plugin settings surfaces have exactly three homes**: `settings.tab.<id>` full pages live in the settings nav; `settings.extensions` (a plugin's own management panel) and `settings.item.*` compact cards live in the plugin detail dialog's 插件设置 section; the Extensions & Plugins inventory footer hosts only per-row `settings.item.*` cards — never the full-page panel, and card titles resolve through the extension registry's display name, never the entry file basename.
- **A settings slot is either a page or a seat, and the namespace says which**: a page is one entry in the `settings.section` list, carrying its nav identity (`id`, `label`, `order`, `icon`, `keywords`); it takes over the built-in row of the same id when one exists (the built-in row's id, keywords and deep links survive; only genuinely new ids add an `ext:` row). A page-owned row is `settings.item.<page>.<row>`: the NAMED page renders it after its own content, so it never gets a nav row of its own. The bug this rule prevents is a plugin's own card showing up twice — once inside its page and once as a second page with the same label (`ui-theme`'s old row seat, label 滚动进度轨, did exactly that beside 外观).

## Remote host management

The guest/mobile header uses `HostManager` for saved-computer switching, renaming, removal, and adding another computer. The manager is a liquid-glass dialog on wide screens and a bottom glass Sheet on phones, capped at `min(76dvh, 680px)` with internal scrolling; it participates in the shared focus, Escape, and Android-back layers. Removing the active computer or choosing Add computer returns to the connect screen. Rows show only the computer label, connection address, and known path type—never the room key or write token. On phones, the session title stays on one ellipsized line and the header retains Panels, Computer, Agents, and Leave as a lightweight glass action group; appearance controls remain available on the connect screen. The connect screen is an open remote-workspace page rather than a technical form card: brand and a task-oriented heading lead into saved computers, a primary Scan desktop QR action, and collapsed pair-code/link alternatives. Theme, accent, and language controls share one row. The dot matrix and accent wash remain behind the content at decorative contrast. The desktop share dialog is named `RemoteAccessDialog`; its current RPC vocabulary is `remote-access.*`, while legacy `collab.*` RPCs and links remain compatible.

The native and remote-browser shells share three width classes: compact below 600px (also short landscape below 480px high and 1024px wide), medium from 600–839px, and wide from 840px. Compact uses a two-stage Composer: resting shows only attachment, text, and voice/send; focus, attachments, model sheets, voice activity, or multiline text reveal the complete model, thinking, and editing controls without unmounting the textarea. Sheets use the same glass, radius, and spring language as the desktop client. Agents are an overlay below 840px and may become persistent only in wide layout; the first subagent never opens an overlay over compact or medium transcripts. Remote desktop web retains its Workspace directory and wide multi-column behavior.

The desktop sidebar instance button opens one `InstanceManagerDialog` for both daemon connections and SSH-backed remote workspaces; the separate sidebar Disconnect button is removed. A new daemon connection is saved only after a successful metadata probe. Settings, announcements, and the instance manager distinguish the desktop shell version from the connected daemon version: a mismatch asks for a full application restart, not an application update.

Pending messages use an inline queue panel on desktop and a bottom glass Sheet in the compact/mobile shell. Both expose pause/resume, restore, delete, send-now, and clear; desktop also supports editing and same-group drag ordering. Pausing stops queue delivery without aborting the active turn. Message text, attachments, stable row ids, order, and pause state survive application restart, and the queue remains accessible while the session is idle. Read-only collaboration links can inspect but never mutate the host queue.

## Brand icon

The shipped mark is the approved champagne-gold orb with the revised headset, placed on the official S5 squircle card and scaled from the 1024 master. `apps/desktop/build/icon.png` is that master (1024×1024 RGBA, 100px transparent margin). `build/icon-dock.png` is the same bytes. `build/icon.png` is the packaging source and the win32 window icon (`ICON_PATH`).

- **Card**: 1024 tile, margin 100px (824/1024 = 80.5%), superellipse n=5, orb centre `(608.5, 616.8)`, radius `381.4`. The official 81-dot field (`r=4.2`, `fill=rgba(236,232,233,0.09)`) is baked into the raster. No orbit ring is drawn. The card stays at 80.5% so the icon sits at the same size as neighboring card-in-card apps; do not bleed it to the tile edge.
- **Scale**: 32px and larger are a Lanczos scale of the 1024 master. 16px only adds light dark seams and a slight unsharp mask on white features that already exist (eyes, smile, headband and earcups) during the 64→32→16 reduction. The headset and the face stay; there is no separate 16px character.
- **Containers**: `build/icon.icns` holds icp4/16, icp5/32, icp6/64, ic07/128, ic08/256, ic09/512, ic10/1024. `build/icon.ico` holds 16/24/32/48/64/128/256, all 32-bit. In both, 16px is the hinted frame and every larger size is the pure scale. `installerSidebar.bmp` and `uninstallerSidebar.bmp` are the same 164×314 bitmap; `installerHeader.bmp` is 150×57; `apps/desktop/installer/ui/assets/brand-mark.png` is 280×280.
- **SVG files embed rasters. They are not traced faces.** These embed the 1024 card master: `build/icon.svg`, `assets/icon.svg`, `packages/client-core/public/favicon.svg`, `web/assets/musepi-mark.svg`, `apps/harmony/AppScope/resources/base/media/app_icon.svg`, `apps/harmony/entry/src/main/resources/base/media/app_icon.svg`. `web/assets/musepi-mark.svg` and both Harmony `app_icon.svg` files are byte-identical to `build/icon.svg`. These embed the same character fully inside the card, both earcups visible: `build/icon-mini.svg`, `build/icon-mini-plain.svg` (one master, not a second face), `build/icon-android-fg.svg`. These embed a silhouette derived from that character: `build/icon-android-mono.svg`, `build/icon-stat.svg`, `build/icon-orb-lineart.svg`, `build/icon-tray-solid.svg`, `build/icon-tray-hollow.svg`.
- **Favicons** under `packages/client-core/public/` (`favicon.svg`, `favicon.ico`, `favicon.png`, and the 16/32/180/192/512 PNGs) use this master. Headphones remain at 16px. `assets/icon.svg` is the same master for the site mark.
- **Android** launcher, round launcher, adaptive foreground, monochrome, and splash PNGs under `apps/mobile/android/app/src/main/res/` are scales of the same character on the existing canvases. `mipmap-anydpi-v26/*.xml`, `drawable/ic_launcher_background.xml`, and `values/ic_launcher_background.xml` stay as they are (`#1B191F`).
- **Harmony** `media/` still accepts only SVG — a PNG file there whitescreens the app (see `docs/mobile-design.md`). Both `app_icon.svg` files stay SVG and embed the raster master. Whether ArkUI paints that embedded image has not been verified on a device.
- **Packaging**: dev Dock calls `app.dock.setIcon(build/icon-dock.png)`. A packaged build uses the bundle icns, so replacing the pngs without repackaging leaves the packaged Dock icon stale. After a manual icns sync, re-sign with `codesign --force --deep --sign - release/mac-arm64/MusePi.app`.
- **Do not regenerate this set with `scripts/regen-brand-icons.py`.** That script still treats the SVGs as per-size vector masters and rewrites the favicon PNGs, the Android rasters, and the base64 tray frames in `apps/desktop/electron/tray.cjs`. The checked-in files are the approved bytes. 32px and larger are scales of the 1024 master; 16px is the hinted frame, not a fresh vector rasterization.
- **Not this master**: `apps/desktop/build/ic_stat_musepi.xml` and `apps/mobile/android/app/src/main/res/drawable/ic_stat_musepi.xml` stay 24dp vectors. Tray frames embedded in `apps/desktop/electron/tray.cjs` are not rewritten from `build/icon-tray-*.svg`. Marketing banners and OG images (`assets/banner.png`, `assets/readme-banner.png`, `web/assets/og-card.png`, `web/assets/og-card.jpg`, `packages/client-core/public/og-image.png`) are separate art. Harmony `connect_*.svg` / `tab_*.svg` are UI icons, not the app icon.

## Icon morph and colour pipeline

### Icon morph rules (StateIcon, spec board「图标 morph 规范与缺口清零」)

- **Shape swap → `<StateIcon on pair>`** (`components/StateIcon.tsx`): any icon that flips with runtime state (play/pause, eye/eye-off, expand/collapse, saved/download, panel direction, fullscreen toggle) morphs between its two shapes instead of hard-swapping. Both shapes stay mounted in an inline grid; the outgoing icon collapses (scale .4 / −90° / fade 120ms) while the incoming one grows in from the opposite side, timed by `--spring`. Pure CSS on purpose: `.gui-motion-off` / `prefers-reduced-motion` degrade it globally with no per-component wiring. 29 sites migrated (commit d55086d6d); 3-way kind icons stay plain `<Icon>` with TODO(P1) for an n-ary variant.
- **Same-shape rotation → keep the transform**: a chevron rotating 180° is not an icon change — rotation is the shortest path. Do not morph what merely rotates.
- **Render-time selection → plain `<Icon>`**: icons picked by static facts (item type, configuration) never morph — there is no state flip to animate.
- **Why not MorphIcon for the sprite world**: `MorphIcon` (morphicons) renders a single stroke-interpolated path (lucide language); the app-wide sprite set is fill-based (Remix-style `<use>` shapes). A path morph turns filled icons into outlines — StateIcon is the sprite-world equivalent with the same reading. Use `MorphIcon` directly for stroke icons (onboarding step icon).
- API: `<StateIcon on={cond} pair={["nameWhenOn", "nameWhenOff"]} className="h-4 w-4" />` — `on` truthy shows `pair[0]`.

### Color pipeline verdicts (chroma.js PoC, spec board「色彩管线 · chroma.js 评估」)

- **chroma-js (guest-client)** owns: custom-accent derivation (`theme.ts deriveCustomAccent` — OKLCH hover ±0.07 away from resting, chroma-drop gamut clamp, contrast-picked foreground) and future contrast gating in ColorPicker (chroma.contrast, WCAG). Cold path: runs only when the accent preference changes (~19KB gzip, called once, not per frame).
- **CSS `color-mix(in oklab, …)` owns**: all per-frame runtime mixing — it is native and free; 60+ usages already. Never reach for a JS library there.
- **tokens.css hand-tuned oklch values own**: the static truth (presets, surfaces, chart colors). Do not generate them with a script — the values ARE the design decisions.
- **Regression lock**: `packages/client-core/test/derive-custom-accent.test.ts` — accent-fg ≥ 4.5:1 for 8 accents × both schemes; the previous sRGB derivation scored 2.2:1 on the brand gold itself.

## File workspace and browser device bar

- **File tree rows**: folders and files share one 28px row with a 14px disclosure slot and a 14px glyph slot; only the left indent moves the text column, so names align across depths. Glyphs select by file family (code, config, data, image, sheet, document, audio/video, archive) rather than one generic document icon. Row actions stay in the existing hover rail; no per-row labels.
- **Open-with capsule**: one control — a leading pill that launches the remembered app and a chevron that opens the app menu. The pill shows the remembered app's real icon (fallback glyph per known app), the menu marks the active app, and the choice is shared with the top-bar open-in control through `musepi-gui-openin-app`. "Open default app" and "Rescan" are menu rows, not header chrome.
- **Markdown file preview**: renders the file as Markdown with its own directory as the base path, so README images resolve and inline; raw README HTML is normalized to Markdown first (images, links, `<br>`, `<kbd>`, centering wrappers) because the shared renderer escapes HTML for chat safety. Web links open in the system browser; workspace paths open in the file pane.
- **Import sessions sheet**: two steps (sources → sessions), scanning only after sources are picked. Results group by source then workspace, with search, per-workspace select-all, imported rows disabled and marked in place, and a pinned footer that owns progress, failures and the primary action. The onboarding import branch embeds the same component (`embedded`); it does not repeat a title or description, and there are no secondary hint paragraphs beyond the read-only safety line. Each source carries one mark in both the picker and the result group head: Kimi Code, Codex and DeepSeek Harness use their `@lobehub/icons` Mono brand logos, other sources keep the lucide glyph through `MorphIcon`, and an unknown source keeps the generic bot. The brand marks import the leaf `@lobehub/icons/es/<Brand>/components/Mono` module: the brand directory entry also pulls `Avatar`/`Combine`, which reach back into `features/agentConfig` and deadlock the brand modules at evaluation time in any file that renders the dialog. Brand SVGs are plain components and therefore bypass `MorphIcon`, which only morphs lucide-style path nodes. A session whose source recorded reference roots beside its workspace carries one faint readout, "Adds N more directory(s)", with the paths on hover: the import then grants reach into all of them, and without the line a multi-directory copy looked single-directory. Single-directory rows show nothing, and narrow hosts drop the readout with the other secondary metadata.
- **Browser device bar**: one compact 36px row of labelled `GuiSelect` controls — size preset, optional emulated dimensions, page background with an always-visible current-value dot + label, and display scale. The preset catalog covers responsive, current iPhone/Pixel/Galaxy phones, folding screens, iPads, and 1280/1440/1920 desktops; legacy phone/tablet/desktop presets remain valid. A sliders popover next to the dimensions provides live width/height dragging in addition to text entry. Background choices are a single-select menu, not hover-dependent swatches. Hidden means the bar renders nothing at all and page emulation falls back to Fit/auto; the browser menu is the only visibility control. The persisted choice remains in `musepi-gui-browser-device-toolbar`. Narrow panes shed scale, background, then dimensions before anything wraps.
- **Marketplace surfaces**: card, meta and empty-state icons are vector components (never emoji); an empty catalog and a filtered-out list use different marks and copy, and a fetch error suppresses the empty state.
- **Selection toolbar**: the five-action chip anchors to the gesture, not the selection box — the pointer release point for drags, the last line rect for keyboard selections — and uses the shared liquid-glass material (`--glass-sheen`, `--glass-border`, `--glass-shadow`, spring-liquid entrance).
- **Browser agent controls**: Settings → Browser owns agent control, search engine, download policy (ask / agent folder / agent size cap), default zoom, custom UA, and the in-app upload consent card. Agent downloads never prompt; user downloads prompt when the toggle is on. Site-initiated file pickers are intercepted in the tab worker and resolved by the pane card, never by a native Chromium dialog. Operation rows show element coordinates, page title, and a post-action thumbnail (max 24 per run).
- **Plugin entrances by layer**: the capability center's Plugins tab lists only official plugins a user can toggle or configure (not preset-only, and not a read-only pack without config or components) plus installed/self-built plugins; Settings → Extensions & plugins keeps the full inventory — read-only prompt/render packs and preset-only personas included — and adds ids, read-only/preset-only tags, and config/component counts per row. Plugin marks come from the manifest (`musepi.icon`: emoji, glyph, or URI) inside a transparent 32px frame with a 0.5px hairline: a declared mark never gets a tile behind it, and an unreadable URI falls back to the name-derived glyph.
- **Session list & composer chrome**: child sessions draw their thread in the disclosure gutter (titles share the parent edge; the last child closes with an elbow instead of leaking into the next root, and an ancestor's line stops once that branch has ended), untitled advisor rows read "Advisor session", the thinking label never wraps vertically, and the running-plugin chip shares the connector row above the input. Settings plugin management is a compact divided list; the marketplace keeps discovery cards with icon tiles and install actions.


## Message attachments, right panel and browser overlays

- **Drop files onto the session to attach (2026-11-06)**: dragging OS files anywhere over the window raises a dashed "Drop to attach files" anchor on the active chat card, shown only while the pointer is inside that card (or the welcome card). Releasing stages the files on whichever composer is mounted — images become front-resized data-URL chips, other files become file chips, both by the existing rules. The anchor claims every *unclaimed* file drag for the whole window: a surface that already handled `dragover` keeps its own `dropEffect`, a modal surface under the pointer stages nothing, and releasing outside the card never lets Chromium navigate the window to the dropped file. Escape or leaving the card withdraws the invitation. The anchor layer takes no pointer events, and its footprint follows the active scene (session or welcome).
- **Drop anchor layer contract (2026-11-06)**: the invitation is not a dialog-like floater — it uses `--z-overlay` (below `--z-modal`), enters at the 130ms menu-floater tier, and claims Escape with `preventDefault()` so a bare Escape cannot interrupt a running turn. One layout read per `dragover` feeds both the hit test and the painted rect, so a card moved by the right-panel spring or a scene cross-fade cannot leave the dashed card behind. Both composer textareas prevent `dragover` themselves; the anchor is a fallback, not their only drop enabler.
- **Video attachments and media blocks**: a video file picked, dropped or pasted into the composer rides as a native `video` content part instead of a workspace reference whenever the desktop bridge can read its filesystem path (a `file://` URL); a pasted clip with no path stays on the workspace-file channel so its bytes are never dropped. The transcript plays it in place, user messages and tool results both. Inline video bytes are externalized to the session blob store on persist and resolved back on load, same as images; providers take the part when the model declares video input and otherwise keep a `[video omitted]` marker. The welcome composer uses the same rule for the first message of a new session. A local `file://` clip is read into inline bytes at the session boundary only when the selected model declares video input (Gemini), so the request carries the clip without an upload service.
- **A missing image is stated, not left broken**: `ImageCardStack` is the one card for every transcript image — user messages, tool results and desktop screenshots alike. When a card's bytes are gone (an expired `blob:sha256:` ref, an undecodable payload) it keeps its slot and its 4:3 geometry, so re-reading history never reflows, and paints the unavailable face instead of the browser's broken-image glyph: a dashed hairline, a 4%-ink hatch, a centred `ImageOff` glyph and one line 图片已不可用 / Image no longer available. There is no alarm colour — an absent image is an absence, not an error — and the treatment is the transcript's pending-placeholder language (`.tr-mermaid-async`). The face is inert: no `role="button"`, no pointer or keyboard handlers, and the lightbox never opens on it. The stack rests on the next image that still loads, swipes and arrow keys cycle only the loadable set, and the counter reports what can be seen (`1 / 1` for two cards with one dead) instead of how many cards exist. Contract: `test/image-card-stack.test.tsx`.
- **Sources card**: each turn ends with a collapsible summary of what was browsed. The header reads "Read-only N pages" or "Read A · passed B", and the body splits into read and passed groups with title, read/passed tag, repeat-visit count, and full URL. Open in panel, open in system browser, and copy link disable when unavailable, copying gives short feedback, and the card is absent when there are no pages.
- **Turn files card**: the header reads "N files changed" with the turn's `+A/−R`. Five rows show by default, "N more files" expands and Collapse restores; each row carries the path and line delta, an explanation replaces per-file stats when they are unavailable, and Open file reveals it in the file pane. Like the sources card, it renders only when there is data.
- **Tool titles**: tool heads lead with the action name plus the argument excerpt (`Run command (bun check)`, `Read file (…/types.ts:2980-3010)`) rather than a repeated "Using/Used" prefix; the spinner and status dot alone carry running versus finished. A failed call appends the first result line in red, so the reason is visible without expanding. Extension and dynamic-plugin lifecycle tools get dedicated cards (path, plugin name and purpose, plugin/package ids, tool lists, errors, raw payload); an `xd://` device call is dispatched to the real tool while it still runs instead of reading as a file write. The run summary counts those calls as "N plugin actions" rather than "Edited N files", and the underscore wire names count under their real category. Unknown tools keep their raw name and no parentheses.
- **Progress updates and tool state**: `notify_user` is a foldable progress row — chevron, title and a right-aligned local `HH:MM`; running starts expanded with a pulsing dot, complete starts folded, and the body stays mounted. Tool cards add a right-side state readout: `Running · 3s` while live (ticking once a second), red `Failed`, `Interrupted` for a cut-off call; success adds no word.
- **Session info card**: this is not a right-panel tab. It is a workspace column between the chat column and the right panel — 288px, content-sized, rounded glass, its own scroll, never covering the transcript. The column keeps its place while the panel is open as long as the row fits both, decided by `sessionInfoSeat` from the panel's reported footprint; below that it folds and the panel takes the row, so the card never changes seats. Its column and the panel move on one width motion, box and contents, so the chat reflows once per toggle in one direction. Visibility is one preference per session, open by default, and the panel never rewrites it. The Chat|Canvas switch and this toggle share the card's header row — switch at the left edge, toggle at the right — so neither floats over a message row. Only a row too narrow to dock floats, and only after an explicit toggle, because the seat covers the transcript it summarizes: it sits on the transcript's right edge, below the header row and above the composer, under menus and tooltips, fading out before it unmounts. Escape or an outside press dismisses it, preference untouched. Project directories, connectors, running plugins, subagents, todo progress and the resource readout live inside the card, giving the composer none of those entries. The primary root and every added directory use the same collapsible row (branch, file count, ±, per-file list on expand); only the primary carries a badge, and a row opens Git focused on its root. Tabs and openable surfaces are listed in full, the card scrolls, no item hides behind a "Show more" count. Connectors are a disclosure whose header actions stay reachable while folded. The resources section is three labelled rows of label, thin bar and value — the MusePi process's resident memory and CPU, machine CPU, and memory used of total — and an unmeasured CPU reads as a dash over an empty bar rather than 0%, so idle never reads as measured.
- **Projects and working directories**: sidebar projects come from the daemon registry (managed or implicit) and support create, rename, delete, and set-primary. The project menu manages extra working directories and flags duplicates in place. The file pane's root selector switches between them, extra roots register tabs by absolute path, and implicit projects stay read-only with a one-step promotion to managed.
- **Browser page context menu**: right-clicking inside a page offers Copy, Paste, Annotate, Inspect element, and Copy link of selected text, disabling what does not apply. The menu shares one overlay stack with rail tooltips: while open, a transparent dismissal layer covers the page host, so clicking the page closes it instead of requiring a click on panel chrome first.
- **Startup diagnostics**: the loading page shows the current phase in a cross-fading status slot. Each phase has its own budget (§3a): past its budget it shows an informational "still working" note, and only a phase stalled past `budget + 15s` — or a boot past 60s — claims the daemon may be stuck and offers Export diagnostics and Restart application. Export works before the daemon is reachable, and the connection-failure page offers the same two actions.
- **Marketplace states**: cards distinguish installed versions from updates (`vold → vnew`) and offer upgrade and upgrade-all. The market splits into installed, catalog, and custom sources, sources can be added, refreshed, and removed with per-source failures shown, and install, uninstall, and upgrade share one confirmation showing source and version.- **Session manager**: the Settings "Sessions" page becomes a full manager. Project, status, and update-time filters with query/reset sit above a search box and a sortable, paged table (name, project, status, last prompt, updated, completed, actions) with multi-select batch archive/restore/delete and a per-row open action. Session defaults and retention stay at the bottom of the same page.
- **Project display names**: every user-facing project name reads as the folder name, never the full path or an on-disk workspace key. Duplicate folder names widen with parent segments (`a/demo`, `b/demo`), and the full path stays in the hover title.
- **Quote comments**: the selection toolbar gains Comment. It expands in place with a one-line quote preview, a comment field, and cancel/add; Enter adds, Escape closes, and an outside click discards only the draft. The comment travels with the quote card into the composer, stays editable, and is sent as part of the quoted body.
- **HTML files open in the side panel browser**: the HTML preview header offers a side-panel-browser action that renders the page fully through the managed browser's local preview channel — styles, scripts, and relative assets included — and keeps relative links and anchors navigating inside the page instead of staying in the file pane's sandboxed iframe.
- **Quote anchors and source highlight**: a quote records the selected text plus its surrounding position, and the source message highlights the quoted span. Clicking the quote card scrolls to the source and flashes once; when the anchor no longer resolves, it falls back to a message jump.
- **Tables and copying**: tables can widen and restore their default width, while copy/download still offer CSV/TSV/Markdown; the session menu can copy the whole conversation as Markdown or only the final summary. Dragging across cells selects a cell rectangle: only rows and columns highlight (the native blue text highlight is cleared), and the ordinary selection toolbar quotes it through 引用到聊天 / 评论 / 复制 / 新建会话 / 添加到笔记 with the region's Markdown, header included — there is no second "quote this region" button floating over the table. A selection that reaches prose outside the table is a text selection: it quotes the prose plus the touched rows of every table it crosses, with that table's real header.
- **Structured annotation card**: element annotations show tag and classes, position and geometry, semantics and state, data-* attributes, and page/capture info in collapsible sections, with the comment field and Include screenshot toggle in the same card. Regions and strokes keep geometry and comment only; turning the toggle off sends no screenshot.
- **Connectors live in MCP settings**: there is no separate Integrations page or concept. MCP connectors are managed and toggled in Settings → MCP servers, while plugins are installed from Extensions & plugins. Capabilities that need platform-specific tools or panels ship as Cordis plugins, disabled by default until the user enables them.
- **Sticky current-turn prompt**: after scrolling up, the current turn's user prompt stays pinned at the transcript top as a one-line glass pill; clicking it returns to that prompt and releases follow. It hides when the prompt row is visible, at the top, or when the turn was opened by an advisor.
- **MCP settings complete browser authorization**: Settings → MCP servers lists configured connectors with transport, URL, and auth kind. OAuth entries offer Sign in; the system browser completes authorization and the app refreshes the connection automatically, with no token to paste. Token and stdio credentials stay in `mcp.json` or the child process, and the page offers no fake input.
- **Current-branch PR**: the session info card shows the branch's PR number and state (open/draft/merged/closed) under the change totals and opens it in the system browser; it renders nothing when there is no PR.
- **Copy shortcuts**: `Mod+Alt+C` copies the whole conversation as Markdown, and `Mod+Alt+Shift+C` copies only the final summary; inputs, textareas, and editable regions keep native copy.
- **Session rows read as ages**: the sidebar row time is the compact last-activity age — `Just now`, `5m`, `12h`, `3d`, `2w`, `4mo`, `1y` (Kimi Code parity) — instead of a clock time for today and a month/day date for older rows. `compactAge` (`packages/client-core/src/lib/format.ts`) owns the thresholds; `.gui-session-time` is a `3.4em` right-aligned `tabular-nums` gutter, so a unit change never moves the title's truncation point. A module-level 30s clock (`useSyncExternalStore`) keeps idle rows aging between `session.tree` refreshes, and the row tooltip still carries the full last-active and created timestamps.

## Segmented controls and the account avatar

- **The three-way pick is a real segmented control** (`settings-sections/git.tsx`): the row used to pack Auto / Pixel face / Initial into three 38px `.gui-avatar-opt` boxes — a square sized for icon buttons (the onboarding personalization step still uses them) — so the labels wrapped vertically, "Auto (GitHub → pixel)" broke into four lines, and the options read as one blob. It now reuses the `Segmented` control from the Changes view row below it: equal-width segments, one sliding thumb, arrow keys plus Home/End, and both rows finally share a control width and position. Labels shorten to Auto / Pixel face / Initial, and the fallback chain (GitHub photo → identity-derived pixel face → initial letter) moves into the row description instead of riding on clipped button text.
- **Segments are built per render**: `t()` reads the live locale, while a module-level constant freezes its copy at import — after a language switch the control kept the old language. Both segment lists (Changes view, avatar source) are now functions that read at render time.
- **Writing the stored avatar must broadcast**: the GitHub avatar URL was written to `musepi-gui-user-avatar` on every `github.authStatus` reply without ever emitting `musepi-user-avatar-changed`, yet chat bubbles read that key synchronously and only re-render on that event. After connecting, disabling, or logging out, already-mounted bubbles kept the previous picture until an unrelated re-render. The write now compares before and after and broadcasts only on a real change, so opening the settings page does not disturb every bubble.
- **The bubble side needs state, not a render-time read**: `UserAvatar` read localStorage during render and reset its failure latch only on mount, so a 404 pinned the fallback face until restart even after switching accounts. The URL and the mode now live in state, sync on `musepi-user-avatar-changed` and `storage`, and clear the latch whenever either key changes; a corrupt stored mode normalises to `auto` so the control never sits with no selection.

- **Header groups, one appearance door (2026-11-15)**: the wide header separates the panel strip from utility controls with hairlines, sizes icon targets to 32px with 15px glyphs, folds model/context metadata away between 841 and 1199px, and replaces the theme segment plus accent and language toggles with one palette popover. Twelve same-weight controls read as a toolbar dump; grouping makes the title and session state legible first. The composer's model name cap rises from 108px to 168px so "Claude Haiku 4.5" is not cut while the row has room.
- **Message names stay horizontal (2026-11-15)**: the transcript gutter is a 28–40px rail built for Latin initials; a CJK display name wrapped into a vertical stack at the bubble edge. Names are single-line and ellipsized (12px on desktop) with the full value in the cell's title.
- **Agents rail names itself (2026-11-15)**: one sticky `Agents · N` line heads the roster; rows previously began at the window edge with no label.

- **Quiet one-to-one transcripts and a real tablet band (2026-11-16)**: when a session has two named participants the role gutters render empty and their columns collapse (`:has(> .tr-gutter:empty)`), so replies start at the content edge instead of 40px in. Between 600 and 839px the transcript and composer cap at a 760px reading column, the files panel regains its two panes, and toasts clear the floating tab bar. Harmony's native tab glyphs were redrawn as outlined fill rings (ArkUI tints fill, not stroke) with sliders replacing the ring that read as a record button.

## The agent capsule and the account control

The session capsule opens the Agent tab and morphs its avatar into that tab's identity; the account control owns settings, shortcuts and remote-access actions. The detailed geometry, interaction and design record lives in [the Agent identity ADR](../adr/2026-11-21-agent-identity.md).

## Session unread and failure markers

- **Two markers, one slot.** A plain unread row keeps the 6px accent dot after its title (`.gui-session-row--unread .gui-session-title::after`). An unread row whose latest completed turn failed takes the other branch instead: `SessionList` drops the unread class and paints `.gui-session-failed` — the shared `.gui-dot .gui-dot-danger` primitive (8px, `--color-danger`) — with `role="img"` and the 「未读 · 最近一轮失败」 accessible name. The markers never coexist: drawing both an accent and a danger dot on one row would read as two additive states instead of "unread" versus "unread and failed". The mobile `SessionsSheet` uses the same 8px leading slot: `.ss-item-dot--unread` takes `--accent`, `.ss-item-dot--failed` takes `--err`, the slot keeps the idle dot's geometry so the row never shifts, and the state name joins the row button's name.
- **Failure is a read state, not a lifecycle badge.** The danger dot appears only for "unread + the latest completed turn failed"; the persisted lifecycle status in `session.list` may describe an older turn, so it never feeds this marker. Opening the session or marking it read removes both dots, and a later successful completion clears the failure too.
- **The daemon is the authority.** `SessionReadStateService` owns the record (completed-turn count, read cursor, `lastFailed`, manual unread) and persists it, so every desktop window, the phone shell and a restarted daemon see one answer. The model and RPC details live in `docs/gui/context-and-session.md#session-read-state`; the GUI no longer keeps a message-count cursor.
- **Marking.** The sidebar context menu's 标记为已读/未读 sends `sessionStatus.mark`; the row reacts at once and the 5s poll reconciles. 全部已读 sends `sessionStatus.markAll` and clears both local sets, because the pet badge and the welcome reminders panel consume the same unread set. Opening a row on the phone sends the read mark, and the desktop dot disappears on its next poll.

## Live dictation

Dictation previews stay outside the document until committed, writes target one frozen range, and global dictation uses the focused composer inside MusePi and the non-focusable HUD outside it. The full protocol and design record lives in [the live dictation ADR](../adr/2026-11-27-live-dictation.md).


## Session intent summaries

Summaries are a system, not a card detail: an intent-level reading of a session produced by one gated background pass after a turn ends, stored in a sidecar that can prove its own freshness. The hover card's 概要 line reads it and falls back to the last reply only when none exists. Design record: [session intent summaries](../adr/2026-11-29-session-intent-summaries.md).
