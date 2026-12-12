---
layout: default
title: Right panel contracts
status: living
summary: The nav rail, the tab strip, and the git panel — one workspace with one width, one active surface, and one set of entry rules.
scope:
  - apps/desktop/src/components/ContextPanel.tsx
  - apps/desktop/src/components/RightRail.tsx
  - apps/desktop/src/components/surface-tabs.tsx
  - apps/desktop/src/components/git-panel.tsx
  - apps/desktop/src/lib/panel-tabs.ts
  - apps/desktop/src/styles
---

# Right panel contracts

English | [中文](right-panel.zh-CN.md)

> This file owns the right-hand workspace: the rail that launches surfaces, the tab strip that holds them, the git panel that lives in one of them, and the width and keep-alive rules they share. Dialog and floating-layer behaviour is `docs/gui/design.md`; the component catalog is `docs/gui/components.md`.
## The rail

- **Drag reorder**: full `@dnd-kit` stack (PointerSensor distance 8 + TouchSensor delay 200/tolerance 6); `arrayMove` resolves against the **full order** and writes it back to localStorage (`writeSurfaceOrder`). Extension-slot tabs (`ext:`) stay outside the SortableContext.
- **⌘/Ctrl hold reveals order numbers**: hold the modifier 500ms → the rail icons paint 1..N (matching the ⌘1..8 jump); releasing, losing focus, or actually pressing a digit consumes and dismisses them until the next hold. app.tsx owns the jump itself; the rail only visualizes the mapping.
- **Badges**: a live count (currently git changed-files, capped at 99+) takes precedence over the order number, which only appears during the modifier hold. The count is read into `aria-label` so screen readers announce it.
- **Rich tooltip**: every registry entry may carry a `description` (i18n key); hover and keyboard focus share a 150ms delay, while a stationary touch opens after 500ms and release dismisses it. One portal, owned by the rail (`RailTooltip`), prefers the icon's left but flips/shifts to remain inside the viewport and follows its anchor on scroll, wheel, and resize. It uses the shared tooltip layer, above the managed-browser page host. Window blur or a disconnected anchor closes it. Escape dismisses without moving focus; dragging suppresses it. Entry/exit is opacity-only and becomes immediate under reduced motion. Standard and rich tips share the L2 glass material without changing their established overlay levels.
- **No scrollbar on the nav rail**: the scroller hides it with `scrollbar-width: none` + `::-webkit-scrollbar { display: none }` and keeps `overflow-x: clip`; the right rail does the same.
- **Not done**: the surface show/hide configuration dialog (openchamber's equalizer entry) — musepi's has-content auto-hide covers it and nobody asked.
- **Surface hide via rail**: right-click a rail icon → "Hide surface" (`ContextMenu`, no nested controls so the icon button stays the drag activator); hidden ids persist (`musepi-gui-right-hidden`) and are filtered from the rail, the ⌘1..8 jump (`app.tsx`), and stale-order backfill; an already-open panel is NOT yanked. Restore from the "…" overflow menu's "Show hidden surfaces" section (per-surface buttons; the overflow renders while hidden exist even with nothing folded). No equalizer dialog — right-click + overflow covers it.
- **One panel width**: the right panel is one workspace, so every tab shares `musepi-gui-right-width` (200–1200 clamp); switching tabs never resizes it. The first valid legacy value in `musepi-gui-right-widths` migrates into the shared key, and drag-end writes only the shared key. `ContextPanel` is the sole width owner.
- **Selected-session reveal**: selecting or creating a session expands its project and the ancestor-session chain that hides it (one reveal per selected id). Unrelated manually collapsed projects and subtrees stay collapsed, so navigation never behaves like “expand all”.
- **has-content fallback rule**: `surfaceVisible` without an explicit predicate falls back to open tabs (`openSurfaces` plumbed ChatView → RightRail → ctx); no built-in flipped yet — flips are one-line product decisions.
- **Rail and panel are shell-level**: the workspace row holds the scene stack (welcome or chat), the panel shell and the rail as siblings, so the rail survives the scene swap and the welcome screen keeps it (OpenChamber layout parity). The panel opens there onto its zero-tab page. Registry descriptors may set `requiresSession`; without a session the rail hides those surfaces, while the empty-state page and the "+" menu list them disabled with a `general.sessionRequired` hint. The pre-session tab set is keyed by the selected project, and creating a session starts a session-keyed set (workspace tabs do not migrate).
- **One window inset for both rails**: the left rail's card gutter IS the window's inset, because it is a direct child of `.gui-main`. The right rail is the last card inside `.gui-chat-surface`, which already carries that same window gutter, so it keeps only its inline-start gutter (the rail-to-card seam) and drops its trailing one; its own trailing gutter stacked a second 8px and made the right edge read twice as wide as the left. Top and bottom stay doubled like every other card — the surface has no vertical gutter at its bottom and folds its top one away. Asserted by `test/rail-window-inset.test.ts`.


## The tab strip

> Background: the tab-primary model (`lib/panel-tabs.ts`, openchamber ContextPanel parity — ONE tab strip hosts every open view regardless of surface; the rail is a launcher) has been in place since 2026-09-15, but the interaction layer never arrived: rail clicks open a target-less placeholder tab (`surface::`), so each surface hosts exactly one rail-opened tab and the strip degenerates into a 1:1 mirror of the rail. M1.12 completes the interaction layer; the model layer is untouched. **A center-pane multi-surface container was evaluated and rejected**: the product keeps the codex-style layout — the main conversation owns the center pane exclusively; every auxiliary surface (terminal/code/board/previews) is carried by right-panel tabs.

### Layout contract (unchanged)

Panel content on the left, 44px `RightRail` flush against the client surface's right edge (`ChatView.tsx` ~2507, sibling of the panel). No structural change; this chapter only adds interaction and removes one visual state.

### Rail semantics — pure launcher

- **No persistent active highlight.** The rail never stays lit to mirror the active tab (hover highlight only). The current active-state styling on the rail item is removed; "which tab is active" is communicated exclusively by the tab strip. Rationale (小袁总, prototype review): a lit rail item reads as an instance tab, which it is not.
- Click = open-or-focus: focus the surface's most-recent tab if one exists; otherwise open its placeholder tab. Clicking the rail item of the already-active surface while the panel is open collapses the panel (existing RightRail parity — Chrome side-panel semantics) and is unchanged.
- **Middle-click or ⌘/Ctrl+click = new instance** (never focus): opens a new tab of that surface with a freshly chosen target (files → directory picker, notes → new note, browser → address entry, others → surface default). The modifier variant must not toggle/collapse the panel.
- Keyboard `Mod+1..N` keeps its existing jump semantics (focus-or-open); no new-instance shortcut is added in this batch.

### Tab strip contract

- Identity stays `surface::target` (`panelTabId`, `lib/panel-tabs.ts:64`): `target` is the instance address (file path / note id), or the managed tab id for Browser. `surface::` (empty target) remains the placeholder for surfaces that support one — a rail click with no open tab opens the placeholder, and the first real open replaces it. Browser tabs always resolve a managed tab id instead of opening a placeholder.
- **"+" button at the strip head** opens the new-instance menu, grouped by surface: each entry carries the surface favicon + "new instance" affordance with its target picker (files → directory, notes → new note, browser → a new blank managed tab). Position: first child of the strip, before all tabs, always visible, never scrolled out (the strip scrolls tabs under it).
- The default per-surface budget stays `PANEL_TABS_MAX_PER_SURFACE = 12` (openchamber parity): evicting spends the oldest non-active tab of that surface. "+" on a surface at budget focuses the oldest tab with a toast instead of silently evicting. Browser projections are unlimited because closing a projected tab also closes its managed peer; a presentation-only budget must not silently destroy browser sessions.
- Strip overflow scrolls horizontally with the existing left/right feathering (`--gui-fade-x`, gui-chat.css horizontal section); the strip never wraps.

### Tab interactions

- **Context menu** (right-click / long-press): browser tabs expose a state-aware action list — new tab to the right, reload, duplicate, rename, copy URL, open externally, mute/unmute, close, close others, and close tabs to the right. Page actions disable on blank tabs; external open additionally requires HTTP(S); close-right disables when the source is last in its column. Duplication creates a new managed tab at the source URL instead of copying the panel identity, and a user rename wins over later page titles for the runtime. Other surfaces keep duplicate, close, close others, and close all. Menu motion and materials follow §5u (L2 float recipe, `--spring-liquid`).
- **Per-session panel state**: the right-panel tab layout is keyed by chat session, and managed-browser tabs carry an owner session. Switching sessions restores that session's split, tab order, and browser tabs; tabs and webviews owned by other sessions stay mounted but invisible, so no session ever sees another's page. Agent reveal only applies when the activity target belongs to the current session.
- **Tab drag shield**: a panel-tab drag mounts the same fixed gesture shield used by pane-width resize, above the page host. Pointer moves that cross the browser peer keep reaching dnd-kit, so same-column reorder and the right-half split drop zone work for browser tabs too.
- **One header row for both layouts**: the single column and each split column render their strip through the same header row (`PanelHead`), which owns the row's height, padding, rule, and bottom gap; the chips box is its only shrinking part, while the add control and window chrome keep their width. The strip no longer re-declares that geometry, so turning split on or off no longer changes the tab row's height. The new column slides in from the divider, the right-half split target fades in while a tab drags, and the dragged chip reads as lifted; `gui-motion-off` and `prefers-reduced-motion` disable all three.
- **Drop resolution**: `lib/panel-tab-dnd.ts` resolves one verdict per pointer position instead of letting `closestCenter` flip between a chip and the column-sized zone. Containment wins, smallest box first, so a chip beats the column that contains it; a release inside the dragged tab's own column but off any chip reorders to that column's nearest other chip; the right-half split target never falls back to a chip because it means "new column"; and a release just outside the strip lands on the nearest chip within 48px. Cross-column verdicts stay zone-authoritative.
- **Split divider**: the two columns are separated by a 7px hit band with a 1px hairline down its centre (VS Code sash / dsh divider semantics). A drag maps the pointer to column 0's share of the track and keeps at least 160px on each side; when the panel is too narrow for two such columns the floor degrades to an even split, on top of a 15% structural floor. Double-click recentres, and a focused divider steps 2% per arrow key (10% with Shift). The share persists with that session's panel layout, and layouts written before the divider existed restore to an even split. The drag mounts the same full-screen gesture shield as pane-width resize, so crossing the browser peer never stalls it.
- Drag-to-reorder uses the existing dnd-kit strip implementation; drop reorders only, never reparents surfaces.
- Close button (×) per tab: hover-revealed, follows the existing strip close affordance; closing the active tab activates its right neighbor (existing behavior). Closing a Browser projection also closes its managed peer, and host-originated closure removes the projection.

### Managed-browser projection and controls

- The managed-browser host remains the runtime and restart-persistence authority. Each managed tab has exactly one right-panel tab, keyed by its managed id in both `target` and `dedupeKey`; the browser pane has no internal tab strip. Add/open, activate, close, duplicate, split-column placement, and Agent reveal reconcile through that id in both directions without remounting the stable webview host. Persisted `browser` and legacy `settings.browser` panel entries are filtered during restoration; host restoration recreates valid projections.
- Every built-in panel tab shows its registry icon. Browser tabs use the page favicon with the browser icon as fallback, and these visuals are decorative. A tab whose managed id is busy or has a dispatched Agent operation shows the Agent badge even in the background, with accessible running-state text.
- The browser menu derives availability from the active managed tab. With no tab or on `about:blank`, find, print, zoom, device-toolbar visibility, page focus, screenshot, copy URL, and hard reload are disabled; opening in the system browser additionally requires HTTP(S). Downloads, history, data clearing, and browser settings remain available globally. Print, screenshot, download-folder, and data-clearing failures produce visible feedback.
- **Managed and external extensions**: the managed toolbar's Extensions popup lists only extensions actually loaded into `persist:musepi-managed-browser`, with a real empty state. Installing an unpacked extension requires an explicit directory choice and a second permission confirmation; removing unloads it without deleting source files. Records persist only id/name/version/path/permissions and reload on restart, while startup failures stay visible. Settings → External browser integrations separately owns Relay status/actions and shared-Chromium extension inventory; those external entries never appear in the managed popup. Full-URL display uses the shared browser-preference store. At ≤480px, annotation, developer tools, and new-tab move into More actions so the address field keeps a usable width.
- **External profile data**: Settings → Browser is divided into General, External browser integrations, and Data through the shared `Segmented`. Import copies cookies and localStorage from the default Chrome profile into the shared automation Chromium; it does not include passwords, the managed Electron partition, profile selection, or synchronization.
- **Structured Agent browser results**: `status`, `read`, and `screenshot` have dedicated cards backed by the same structured results the Agent receives. State distinguishes controlled and visible tabs and shows navigation facts; text shows scope, block counts, truncation, continuation, and capture time; screenshots show dimensions, byte size, path, and capture time beside the image. Raw JSON stays behind a disclosure, and the existing run timeline remains the interaction view.
- **Turn sources**: one deduplicated Sources card per turn groups pages read from pages passed through. Successful structured reads and legacy `observe` steps count as reads; `open`/`goto` counts visits. Repeated URLs preserve first-seen order and open counts, while screenshots, clicks, and status calls never invent a visited page.
- **Snapshot actions**: element and visual snapshots carry ids, capture time, bounded pages, and a 60-second tab-scoped lifetime. Ref actions and coordinate actions show their own element/visual cards plus success or failure receipts; stale refs never produce a blind click. The prompt teaches fresh snapshots after navigation or re-render.
- **Original crops, paths and device configuration**: visual crops read the original capture and show source snapshot, region and capture time without creating a new clickable snapshot. Continuous drag paths return the ordinary action receipt. Device catalog/configuration cards distinguish CSS viewport and mobile/touch identity from display scale; the Agent re-observes after device changes.
- **Retained history and downloads**: history and download cards read the same profile records returned to the Agent, newest first and independent of currently open tabs. History shows title, URL and visit time; downloads show filename, status, byte progress and optional save path. A save path is evidence, not a file-existence claim.
- **Navigation and observable waiting**: navigation cards show the action and actual current URL/title after navigate, search, history movement, reload, stop, or load-state waits. Condition waits show match/timeout and lastObserved so an unsuccessful wait is inspectable rather than a generic failure.
- **Dialogs and tab control**: pending and handled JavaScript dialogs have compact cards showing type, message, prompt text, outcome, and whether the Agent, user, or auto-policy answered. `activate` selects a control target without revealing it, `switch` reveals the real target, and `release` detaches Agent control while explicitly showing that the page remains open.
- Device presets, dimensions, display scale, and page background use the shared disabled semantics on blank pages: native/ARIA disabled state, no pointer or keyboard activation, no hover preview, and visible focus treatment when enabled. Collapse/reveal stays available, and the menu can show or hide the toolbar on nonblank pages.
- Generic tooltips snapshot the current `title` on each hover/focus interaction and restore it only when no newer external title has appeared. The maximize control's icon, tooltip, and accessible name are store-driven and update in the same click that commits the geometry; the imperative controller never writes labels separately.

### Motion

All additions ride the §5s ladder: tab open = shared-element grow from the invoking affordance (rail icon / "+" / menu item) with `--spring-liquid`; focus-or-open flash = 700ms accent-muted fade (prototype `flash` keyframes precedent); new-instance menu = §5u enter/exit. No new tokens, curves, or scrims.

### Acceptance

- Same-surface multi-instance works end-to-end: two Files tabs for different directories, two Browser tabs for different URLs, duplicated note tabs — each with its own `surface::target` identity and content.
- Rail shows zero persistent highlight in any state; hover-only. Click/middle-click/⌘-click semantics per above.
- "+" menu reachable and keyboard-navigable (↑↓ Enter Esc, focus returns to the strip, `use-floating-menu` four-state contract per the M2-2.6 AttachMenu precedent).
- Context menu duplicate/close-others/close all functional; budget eviction surfaces a toast instead of silent eviction.
- biome + tsgo green for desktop-app; i18n keys land in the rail/panel domain files with `en as const satisfies Record<ZhKey, string>` parity; contract tests cover id-generation and open-with-target paths (no static echo).

### Implementation anchors

- `lib/panel-tabs.ts` / `lib/use-panel-tabs.ts` — model; `open(descriptor)` already accepts `target`/`dedupeKey`. No model change expected.
- `ChatView.tsx:796-808` — `setActiveView` is the single choke point that drops `target` today; new-instance flows thread a target through it (or call `panelTabs.open` directly with the descriptor, keeping `setActiveView` for focus-only paths).
- `components/RightRail.tsx` — remove persistent active highlight; add `onAuxClick` middle-click and meta/ctrl modifier branch calling the new-instance flow.
- `components/surface-tabs.tsx` (SurfaceTabStrip) — "+" button, context menu, duplicate/close-others actions.
- New-instance target pickers reuse the M2-2.6 plus-menu picker patterns (directory picker / note create / address input) — do not fork new floating-menu machinery.

### Android emulator tab

The bundled `android-emulator` plugin uses the existing tab model; it adds no second panel or title-bar tab. It is session-provided: no unused rail launcher or empty/new-tab entry appears, and a successful Agent screenshot opens the device tab. Its content keeps device/AVD selection and debugging controls in native labeled controls, with the live device image as the primary surface. The image scales to the available width without changing device-pixel coordinates. Primary-pointer tap and drag operate the device, Pointer Capture preserves a drag outside the image, and only this image suppresses native touch scrolling and selection. Back/Home/Recents, text, APK/activity, UI-tree, logcat, and screenshot actions remain ordinary keyboard-focusable controls; errors use an alert region. Single-line text input is limited to printable ASCII.


## The git panel

The right git panel closes the remaining gaps against a full git client, in the same sub-tab shell:

- **Stash tab** (`StashPane`, third `GitPaneTab`): message input + `git.stashPush` (untracked included; a clean tree returns `{ok, empty}` rather than an error), entries from `git.stashList` (`%gd%x1f%gs%x1f%cr%x1f%H` format — ref, subject, relative age, hash), per-row pop (`git.stashPop`, applies + drops; git keeps the stash on conflict and the stderr surfaces) and drop with a **two-step confirm** (× → check icon). Stash rows reuse `gui-changes-row` for visual consistency with the changes tab.
- **Changes diff**: the existing file tree expands into a read-only `MonacoDiffEditor` without replacing the tree, staging actions, or panel tabs. The editor follows `musepi-gui-chat-difflayout`: inline and side-by-side are fixed modes, while dynamic switches to inline below 720px. Long unchanged regions collapse; the toolbar shows the current change position and provides previous/next navigation. Binary, oversized, or unavailable content keeps the existing patch view. A selection in the diff quotes into the composer with its `path:line` anchor (the line-annotation path). The changes list is flat (no nested card chrome), carries one shared search row filtering by path, one meta line (branch + base; ahead/behind lives on the sync pill), and real stage/unstage buttons beside the row button.
- **Turn review surface** (`review`, dsh changes-review parity): one turn's changed files behind a file selector, navigable across turns. Diffs come from the edit operations' own carried patches (entry-derived, no daemon snapshot); a plain write with no carried diff falls back to the working-tree comparison and is labeled by the editor's staged/unstaged toolbar. Opened from the turn-files card row click (files without a review host keep opening the file directly) or the rail.
- **Sync row** (`GitSyncControls` on the sub-tab bar, reachable from every git tab): fetch / pull / push icon buttons + the upstream `↑n ↓m` pill (re-read from `git.status` after every op; errors truncate inline beside the buttons). Pull is **always rebase** (`git pull --rebase --no-autostash`) — no merge commits, and a dirty tree fails loudly instead of a silent autostash.
- **Daemon RPCs** (module-level `runGit(cwd, args, timeoutMs)` helper — same spawn-and-cap shape as `runGh`): `git.fetch` (`fetch --all`), `git.pull`, `git.stashList`, `git.stashPush`, `git.stashPop`, `git.stashDrop`; `github.prs` gained a passthrough `state` param (`open|closed|merged|all`). The `legacy-routes.ts` allowlist also picked up the previously missing `git.push` / `git.identity` (drift fix — the list had fallen behind the handlers).
- **Board state filter**: `PrPane` fetches with the selected state (`PR_STATE_SEGMENTS` adds 已合并/`merged` alongside open/closed/all) — gh supports `merged` natively, no client-side filtering. Detail labels/reviewers became removable chips (`gui-chip-x` × button → `github.prEdit removeLabels/removeReviewers`, open PRs only).
- **Settings Git tab auth card**: `github.authStatus` now reports `source: "oauth" | "gh-cli"` and `updatedAt`; the card distinguishes 设备授权 vs gh CLI (it previously claimed gh CLI for both — a straight-up bug) and shows the connection date for device-flow tokens.

Non-goals this round (deliberate): hunk-level stage/discard (needs byte-exact patch validation), merge/rebase/cherry-pick from history, branch delete/rename, multi-account GitHub (single daemon-owned token), GitLab/Linear providers.

