# LaneSwitch reverification record (#W382/#W393 step 1)

Date: 2026-12-16. Base: `5531ade4a` + `436cf8dfa` (this branch).

## TLA

Command: `TLA2TOOLS_JAR=<main repo>/.kimi-tmp/tla/tla2tools.jar bun run test:tla`

Result: **16/16 cases matched** — `Lane switch safe` passes;
`Lane switch wrong correction` reproduces the expected
`Invariant StableMatches is violated` counterexample. All 14
pre-existing cases unchanged.

## Probe

Command: `bun apps/desktop/scripts/gui-probe.ts
apps/desktop/scripts/gui-probe-scenarios/session-switch-lanes.tsx
--theme light,dark --out .tmp-verify/session-switch`

Result: exit 0; expectations `workbenchHasToolCard=true`,
`botHidesToolCard=true`, `groupHidesToolCard=true` in both themes.
Frames: `.tmp-verify/session-switch/session-switch-lanes-light.png`,
`session-switch-lanes-dark.png` (main checkout `.tmp-verify/`).

Note: the turn-nav rail is a ChatView-level surface, so lane signatures
here are tool-card visibility at the Transcript level.
