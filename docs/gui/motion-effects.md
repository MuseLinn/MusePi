---
layout: default
title: Motion curves and classic effects
status: living
summary: Send-flight spring curves, zero-style-shift bubble flight, plugin seam, and MusePi placement matrix for the classic micro-effect library.
scope:
  - packages/client/motion
  - packages/client-core
  - apps/desktop
---

# Motion curves and classic effects

English | [中文](motion-effects.zh-CN.md)

The MusePi Design System splits UI and motion assets across five roles:

1. **Foundations & Materials** — `tokens.css`, liquid glass (`gui-liquid-glass`), theme skins (`ui-theme`), seasonal touches (`ui-seasonal-touches`).
2. **Controls** — `@musepi/client-ui-primitives/controls`.
3. **Data & Status** — `@musepi/client-ui-primitives/data`, `@musepi/client-ui-charts`, `@musepi/client-ui-status`.
4. **Motion & Structural Primitives** — `@musepi/client-motion` (physics kernel, curves, View Transitions) and `@musepi/client-ui-primitives/motion` (`FoldRegion`, `Reveal`, `HeightMorph`, `SlidingIndicator`, `useFlipList`).
5. **Effects & Sensory** — `@musepi/client-motion/effects` (`effects.css`), `disintegrate.ts`, `visual-effects.ts`, `cuelume` sound cues.

## Send-flight spring curves

Defined in `packages/client/motion/src/client/send-flight-curves.ts` (zero DOM, shared across desktop, mobile, HarmonyOS, and plugins). The default preset is **`fluid`**.

| ID | Label | Feel | Arc lift |
| --- | --- | --- | --- |
| `fluid` | Fluid Spring | Default multi-channel organic spring (`position` 0.44s/0.99, `scale` 0.34s/0.86, `height` 0.38s/0.96, mild velocity pulse) | `0px` |
| `crisp` | Crisp Direct | Critically damped (0.34s, ζ = 1.0), zero overshoot | `0px` |
| `arc` | Gentle Arc | Position-coupled parabolic arc with subtle settle | `24px` |
| `slingshot` | Slingshot | Snappy launch with crisp arc and elastic settle | `34px` |
| `pillow` | Marshmallow Float | Soft loft and gentle cushion settle | `18px` |

### Zero-style-shift contract

`packages/client-core/src/lib/send-flight.ts` clones the **real mounted `.tr-md` / `.tr-prose` / `.tr-user-plain` user bubble** into a `document.body` fixed portal (`z-index: 1200`, isolated from `.gui-scene-chat` containment/clipping, `.gui-chat-column` stacking, and scroll masks) while keeping the underlying in-flow bubble at `opacity: 0` to reserve exact layout space. It copies computed `background`, `border`, asymmetric `border-radius`, `box-shadow`, `backdrop-filter`, padding, typography, and line wrapping verbatim so the final frame matches rest with zero visual snap. A `trackRaf` loop follows live viewport shifts when tail rows push the bubble upward, syncing both the clone and active Poof cluster via `EffectHandle.setOffset(dx, dy)`. On Welcome → Session launches, `deferStartToPaint: true` holds the animation at `t = 0` until the first painted frame so heavy mount commits cannot consume the flight clock, and `Transcript` gates `TailPresence` until touchdown (`onLanding`).

### Bidirectional Welcome ⇄ Session composer morph

`packages/client/ui-conversation/src/client/composer-morph.ts` pairs a non-reflowing `.gui-composer-morph-shell` layer inside `.gui-scenes` (`z-index: 4`, `contain: strict`, clamped `border-radius <= height / 2`, `settleTransitions: true`) with an un-scaled `translate3d` ride on the persistent `composerWrapRef` (`z-index: 5`) so text and toolbar icons never stretch. On Welcome → Session, non-form welcome chrome is snapshotted right before submit and exits cleanly over 150ms (`captureWelcomeExitChrome`), while `GuiSessionStore.promoteSessionId` promotes provisional `pending:<uuid>` stores in place without a second teardown.

## Classic effects library and MusePi placement plan

All effects live in `@musepi/client-motion/effects`, require zero external libraries, and honor both `.gui-motion-off` and `prefers-reduced-motion: reduce`.

| Effect ID | Origin | Planned MusePi surfaces | Trigger & restraint | Reduced-motion fallback |
| --- | --- | --- | --- | --- |
| `poof-random` | macOS Dock Poof | User message bubble landing (default) | Fires once at physical touchdown; perimeter-adaptive white scalloped cloud rotating across 4 variants without immediate repeat | Instant rest, no cloud |
| `poof-vanish` | macOS Dock Poof | Composer attachment chip removal, mode button vanish, quick tag delete | Centered classic Poof cluster (`mode: "vanish"`) on explicit user removal | Instant hide/remove |
| `comic-puff` | Cartoon Puff | Optional send-landing preset, desktop pet playful click | Selectable under Appearance → Effects; outlined lobes + impact ring + 4 stars | Instant rest |
| `ripple` | Material / Glass | Optional send-landing preset, send button confirm | Concentric matching-radius glass rings + diagonal sheen pass | Static highlight |
| `spark` | Classic Sparkle | Optional send-landing preset, bookmark/pin toggle | 8 four-point twinkling stars lifting gently around the perimeter | Instant toggle |
| `speedline` | Persona / Celeste UI | Optional send-landing preset, command palette quick run | Crisp 240ms radial speedline ticks; never looped | No lines |
| `genie` | macOS Dock Genie | Message sucked into queue chip, notification sucked into bell icon, card folded into right rail | Pinch-waist clip-path suction toward target anchor rect | Direct collapse/fade |
| `attention-bounce` | macOS Dock Bounce | Background subagent finished, pending approval on Agent Island / rail icon | 1–2 gravity hops with landing squash; capped to once per event | Static badge |
| `invisible-ink` | iMessage Invisible Ink | Vault secret peek, sensitive env preview, folded reasoning spoiler | Shimmering dust veil (`button`); click/Enter/Space blows specks radially away | Instant toggle |
| `gooey-morph` | Dynamic Island | Agent Island splitting/merging secondary status pills (recording, queued, tool) | Temporary SVG metaball filter during morph window only, removed on settle so `backdrop-filter` glass stays sharp | Plain show/hide |
| `magnetic-sheen` | Nintendo Switch Focus | Welcome suggestion cards, theme preset cards, plugin market cards | Subtle pointer pull + diagonal sheen on hover & `:focus-visible` (never `:focus-within`) | Static border highlight |
| `confetti` | Indie Game Celebration | First-run onboarding complete, plugin install success, checklist cleared | 14–20 geometric pieces for ~560ms; reserved strictly for milestone completions | Silent success toast |
| `stamp-thud` | Stamp UX | Approval card approve/deny lock-in, verification pass, task archive | `scale(1.32 → 0.95 → 1)` settle + matching border-radius ring | Immediate final badge |
| `disintegrate` | Particle Erosion | Notification item delete & clear-all, history row removal | Zero-dep WAAPI dust erosion (`playDisintegrate`); existing `animejs` caller remains intact | 160ms short fade |

## Disintegrate engines (`disintegrate.ts` vs `playDisintegrate`)

- **`packages/client-core/src/lib/disintegrate.ts`** (`animejs`): progressive `linear-gradient` `mask-image` erosion front + `blur(1.6px)` plus **batched `disintegrateCards()`** (shared 900-particle viewport budget and 18ms per-card stagger). Used by notification center single/bulk deletes and clear-all (`bell.tsx`, `page.tsx`, `NotificationFeed.tsx`) to avoid jank on large stacks.
- **`playDisintegrate`** (`@musepi/client-motion/effects`, zero-dep WAAPI): single-element erosion with color sampling and `mask-image` keyframes. Used by lightweight one-item destructive exits (todo item delete, archived session delete).

## Wired product surfaces

- **`poof-random`**: default message send-flight landing (`packages/client-core/src/lib/send-flight.ts`).
- **`poof-vanish`**: `GoalChip` disarm (`mode-chips.tsx`), quote & image-annotation removal (`quote-cards.tsx`), queued message delete (`queue-panel.tsx`), and composer attachment chip remove (`composer-frame.tsx`, covering both Hero and Session composers).
- **`comic-puff`**: optional send-landing preset and `MultiPetStage` double-click petting feedback (`MultiPetStage.tsx`).
- **`ripple`**: optional send-landing preset and `SendButton` confirm click (`action-buttons.tsx`).
- **`spark`**: optional send-landing preset and `SessionsSheet` pin-to-top toggle (`SessionsSheet.tsx`).
- **`genie`**: inline queue collapse into the queue count pill (`queue-panel.tsx`).
- **`attention-bounce`**: notification bell unread-count increment (`bell.tsx`) and new warn/danger pods (`island-deck.tsx`).
- **`gooey-morph`**: `IslandDeck` inner non-glass rows box when transitioning between empty and populated (`island-deck.tsx`; never applied to a `backdrop-filter` surface).
- **`magnetic-sheen`**: `MarketplaceCard` (`packages/client/ui-plugin-market/src/client/MarketplaceCard.tsx`), `SuggestionChips` (`packages/client-core/src/components/shell/SuggestionChips.tsx`), and theme preset cards (`apps/desktop/src/plugins/ui-settings-appearance/page.tsx`).
- **`confetti`**: onboarding launch CTA (`OnboardingOverlay.tsx`), plugin install completion (`PluginInstallDialog.tsx`), and completing the last remaining task of a todo phase (`todo-panel.tsx`).
- **`stamp-thud`**: `ApprovalCard` approve / allow-for-session / always-allow / deny actions (`packages/client-core/src/components/ApprovalCard.tsx`) and `SessionSidebar` task archive (`SessionSidebar.tsx`).
- **`speedline`**: `CommandPalette` execution (`CommandPalette.tsx`).
- **`disintegrate`**: zero-dep WAAPI `playDisintegrate` on todo task removal (`todo-panel.tsx`) and confirmed archived session deletion (`SessionSidebar.tsx`); notification center bulk clear-all continues to use `packages/client-core/src/lib/disintegrate.ts`.
- **`invisible-ink`**: shipped as `<InvisibleInk>` in `@musepi/client-ui-primitives/motion` (`InvisibleInk.tsx`). The secret vault (`ui-secrets/page.tsx`) remains intentionally write-only and never loads or reveals plaintext secret values; ordinary expanded thinking blocks are left unobstructed.
- **`splash-curtain` & `StartupSplash` (Variant C comic-poof reveal)**: `StartupSplash.tsx` fires `playSpeedline` and `playPoof` (`mode: "vanish"`, `variant: "poof-dense"`) off the real MusePi `BrandMark` / configured mascot sphere when `ready` flips `true` on every cold startup hand-off (billowing cleanly over the revealed workbench without lengthening `SPLASH_HANDOFF_MS`). `SplashCurtain.tsx` renders the same real `BrandMark` / mascot strictly on explicit `musepi-play-splash` replay (no double splash).
- **`onboarding-spotlight` (Lifecycle Chain & Settings tour)**: `OnboardingSpotlight.tsx` supports single-step cues and multi-step non-blocking SVG-masked tours (`showOnboardingTour`). First-run hand-off (`musepi-onboarding-finished` with `firstRun: true`) highlights the live composer and clears with `playSpark` on real send; `GettingStarted` steps highlight pinpoint Settings controls; the Settings nav header `?` button (`musepi-settings-tour`) runs a 3-step transparent tour across search/nav, active page, and footer quick links.

## Plugin extensibility

Plugins contribute declarative curves and landing effects via the daemon `motion` service (`packages/coding-agent/src/extensibility/plugins/services/motion-service.ts`):

- `ctx.motion.registerCurve(curve)` / `registerSendFlightCurve(curve)`
- `ctx.motion.registerEffect(effect)` / `registerMotionEffect(effect)`

Entries ship over `extensions.list.{sendFlightCurves,motionEffects}` and merge ahead of built-ins by id (`contributed → built-in`). Physical channel values are clamped and CSS colors containing `url()`, `image*()`, or `expression()` are rejected.
