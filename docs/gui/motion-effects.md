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

`packages/client-core/src/lib/send-flight.ts` promotes the **real mounted `.tr-md` / `.tr-prose` user bubble** to `position: fixed` at its exact resting viewport rectangle while its parent reserves `minWidth`/`minHeight`. Its `background`, `border`, asymmetric `border-radius`, 3-layer `box-shadow`, typography, and line wrapping never change during flight. Prior visible `.tr-vrow` rows glide upward on the same double-rAF `document.timeline` clock (`t0`), and the landing effect fires at physical touchdown (`resolveLandingMs(curve)`).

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

## Wired product surfaces

- **`poof-random`**: default message send-flight landing (`packages/client-core/src/lib/send-flight.ts`).
- **`poof-vanish`**: `GoalChip` disarm (`mode-chips.tsx`), quote & image-annotation removal (`quote-cards.tsx`), queued message delete (`queue-panel.tsx`).
- **`genie`**: inline queue collapse into the queue count pill (`queue-panel.tsx`).
- **`attention-bounce`**: notification bell unread-count increment (`bell.tsx`) and new warn/danger pods (`island-deck.tsx`).
- **`gooey-morph`**: `IslandDeck` inner non-glass rows box when transitioning between empty and populated (`island-deck.tsx`; never applied to a `backdrop-filter` surface).
- **`magnetic-sheen`**: `MarketplaceCard` (`packages/client/ui-plugin-market/src/client/MarketplaceCard.tsx`) and `SuggestionChips` (`packages/client-core/src/components/shell/SuggestionChips.tsx`).
- **`confetti`**: onboarding launch CTA (`OnboardingOverlay.tsx`) and plugin install completion (`PluginInstallDialog.tsx`).
- **`stamp-thud`**: `ApprovalCard` approve / allow-for-session / always-allow / deny actions (`packages/client-core/src/components/ApprovalCard.tsx`).
- **`speedline`**: `CommandPalette` execution (`CommandPalette.tsx`).
- **`invisible-ink`**: shipped as `<InvisibleInk>` in `@musepi/client-ui-primitives/motion` (`InvisibleInk.tsx`). The secret vault (`ui-secrets/page.tsx`) remains intentionally write-only and never loads or reveals plaintext secret values.

## Plugin extensibility

Plugins contribute declarative curves and landing effects via the daemon `motion` service (`packages/coding-agent/src/extensibility/plugins/services/motion-service.ts`):

- `ctx.motion.registerCurve(curve)` / `registerSendFlightCurve(curve)`
- `ctx.motion.registerEffect(effect)` / `registerMotionEffect(effect)`

Entries ship over `extensions.list.{sendFlightCurves,motionEffects}` and merge ahead of built-ins by id (`contributed → built-in`). Physical channel values are clamped and CSS colors containing `url()`, `image*()`, or `expression()` are rejected.
