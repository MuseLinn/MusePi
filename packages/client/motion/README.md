# `@musepi/client-motion`

The shared one-take motion layer for every client surface: View Transitions morph helpers (`morphSurfaceFrom` / `morphSurfaceBack` / `morphSurfaceClip` / `withViewTransition`), the motion kill-switch read (`motionDisabled`, app toggle + OS preference), and the CSS-token motion pair (`oneTakeMotion` / `dismissEasing`).

It sits at the bottom of the client stack on purpose: `client-core`, lower UI packages (`ui-plugin-market`) and `client-locale` all consume it, and none of them may depend upward. One capability, one package — the same granularity the daemon-side Cordis services use, applied to the rendering layer: morphs are named whole surfaces (shared container transitions), never hand-rolled FLIP.

## Motion scheme

`MOTION_SCHEME` (`src/client/motion-scheme.ts`) is the single source of truth for spring parameters across CSS, JS springs, and HarmonyOS ArkTS, using the `(response, dampingFraction)` dialect:

| Token | Response (s) | Damping | Family |
| --- | --- | --- | --- |
| `spatialFast` | 0.28 | 0.70 | Position/size (slight overshoot) |
| `spatialDefault` | 0.32 | 0.80 | Position/size (slight overshoot) |
| `spatialSlow` | 0.36 | 0.88 | Position/size (slight overshoot) |
| `spatialRelease` | 0.28 | 0.64 | Drag-release / cancel rebound |
| `effectsFast` | 0.20 | 1.00 | Opacity/color (no overshoot) |
| `effectsDefault` | 0.28 | 1.00 | Opacity/color (no overshoot) |
| `effectsSlow` | 0.40 | 1.00 | Opacity/color (no overshoot) |

- **Generation and gate**: `bun run gen:motion-tokens` emits `packages/client-core/src/styles/generated/motion-tokens.css` (`--motion-<kebab>` `linear()` curves plus `--motion-<kebab>-duration`) and `apps/harmony/entry/src/main/ets/common/motion-tokens.ets` (`motionSpatial*()` / `motionEffects*()` returning `ICurve`). `scripts/check-motion-tokens.ts` (wired into `check:tools`) enforces freshness, forbids raw `springMotion` / `responsiveSpringMotion` / `interpolatingSpring` calls outside `motion-tokens.ets`, and rejects dead `duration:` fields paired with motion helpers.
- **Aliases and JS bridge**: `--spring-snappy` aliases `var(--motion-spatial-fast)` in `tokens.css` and `gui-base.css`. `springPhysics()` in `client-core/lib/spring-motion` resolves explicit `stiffness`+`damping` first, then `response`/`dampingFraction`, then legacy `visualDuration`/`bounce`; `schemeSpring(token)` looks up a scheme entry.
