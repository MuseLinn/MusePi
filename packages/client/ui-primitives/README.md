# `@musepi/client-ui-primitives`

Shared interaction primitives with no locale or product-state dependency:

- `FoldRegion`: one grid-track collapse for every foldable surface.
- `Checkbox`: the one token-styled checkbox (`button[role="checkbox"]`, checked / indeterminate / disabled / labelled or `ariaLabel`, ≥32px target and 44px under a coarse pointer).
- `useScrollShadow` / `attachScrollShadow` / `useDeepScrollShadow`: scroll-edge feathering through the shared data attributes.
- `ScrollEdgeBlur` (`ScrollEdgeBlur.css`): sibling scroll-edge blur band for `.gui-scroll-frame` and `overlay` hosts; `progressive` renders 5 self-masked graduated blur layers (`1 → 2.5 → 5 → 9 → 14px`) inside an unmasked wrapper with zero tint wash (`--edge-blur-top-solid` / `--edge-blur-end-solid` / `--edge-blur-tail`, with `--edge-blur-solid` retained as top fallback) so translucent cards show no color seam (`ΔRGB = 0`).
