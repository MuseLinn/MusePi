# `@musepi/client-motion`

The shared one-take motion layer for every client surface: View Transitions morph helpers (`morphSurfaceFrom` / `morphSurfaceBack` / `morphSurfaceClip` / `withViewTransition`), the motion kill-switch read (`motionDisabled`, app toggle + OS preference), and the CSS-token motion pair (`oneTakeMotion` / `dismissEasing`).

It sits at the bottom of the client stack on purpose: `client-core`, lower UI packages (`ui-plugin-market`) and `client-locale` all consume it, and none of them may depend upward. One capability, one package — the same granularity the daemon-side Cordis services use, applied to the rendering layer: morphs are named whole surfaces (shared container transitions), never hand-rolled FLIP.
