# Session-switch baseline reference (#W413 step 1)

Baseline data of record: `spec/SwitchBaseline.md` on this branch
(merged via `80748d49f`), produced by `scripts/bench-session-derive.ts`
and `apps/desktop/test/session-switch-stress.test.tsx`. This note cites
that snapshot instead of re-recording it; numbers below are quoted, not
re-measured, except where marked.

## Quoted baseline (happy-dom component level)

- Settle medians (5 reps): wb→bot 107ms, bot→wb 113ms, bot→group 92ms,
  wb→DM 79ms, DM→wb 109ms — all 2-step honest frame sequences.
- selectionLaneSync: 0.0001ms/call pure-function median.
- Cold derivation: 8001 entries deriveTurnsUncached 10.6ms,
  collectTurnReviews 5.6ms (warmup-discarded medians of 7), vs the
  #W378 reference of 17.9ms for 8k cold derive.
- Windowing: Transcript mount flat vs journal size (200→5334 entries:
  108/92/111ms, 40 Markdown nodes constant). Full ChatView cold mount
  at 8001 entries ~1020ms in happy-dom (first-mount JIT + host faces).

## Gap confirmation against the baseline

Already fixed since the snapshot (merged):
1. Seed-expiry revisit fallback — resolved-role cache (#W407, merged).
2. Derive-cache round-robin eviction — cap 4→32 (#W408, merged).

Remaining open items from the baseline, disposition in this ticket:
3. Cold-mount render cost: re-measured in real Chromium (#W417,
   `session-switch-cold-8001` probe) on the 8001-entry journal —
   derive 23–27ms, turn-index/walk/filter/other scans 22ms combined,
   Transcript-only mount 565–739ms (80 Markdown nodes), full ChatView
   mount 2473–3844ms across runs (first/second mounts similar). The
   residual is rendered host-surface work in ChatView, not derivation,
   scanning, or windowing. One proven no-op write was removed: the
   chat-row ResizeObserver now bails out when the width is unchanged
   (`d62fcb8`); its isolated latency effect was within run-to-run
   variance, so no larger gain is claimed.
4. session.open 34.8ms (#W378 given): daemon face, not re-measured at
   component level; unchanged, still cited as given.
5. Narrow-viewport media-query drawer layout: mini-surface state
   machine covered by stress tests; true 390px CSS drawer layout
   remains probe-frame evidence only.
