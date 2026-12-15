# Session-switch baseline snapshot (#W382/#W406)

Reproducible measurements taken on HEAD `11d00c534` (base `5531ade4a`),
happy-dom component level unless noted. Re-run:
`bun scripts/bench-session-derive.ts` and
`bun test --isolate apps/desktop/test/session-switch-stress.test.tsx`
(settle timings log medians; assertions are lane correctness only).

## Settle decomposition (median of 5, frames honest 2-step)

| Switch | Median | Runs |
|---|---|---|
| workbench→bot | 107ms | 93–129 |
| bot→workbench | 113ms | 94–135 |
| bot→group | 92ms | 79–108 |
| workbench→DM | 79ms | 66–118 |
| DM→workbench | 109ms | 90–140 |

selectionLaneSync pure call: 0.0001ms median (10k×4 shapes).
Contains happy-dom act/sleep overhead — relative decomposition only.

## Derivation (warmup discarded, median of 7)

| Entries | deriveTurnsUncached | collectTurnReviews |
|---|---|---|
| 1500 | 2.6ms | 1.0ms |
| 6000 | 6.8ms | 4.4ms |
| 8001 | 10.6ms | 5.6ms |

#W378 baseline for comparison: 8k cold derive 17.9ms (same order),
session.open 34.8ms (daemon face, not re-measured in this snapshot).

## Cold mount scaling (Transcript alone)

| Entries | Mount median | Markdown nodes in DOM |
|---|---|---|
| 200 | 108ms | 40 |
| 2000 | 92ms | 40 |
| 5334 | 111ms | 40 |

Windowing holds: mount cost flat vs journal size. Full ChatView cold
mount at 8001 entries measured ~1020ms median in happy-dom (first-mount
JIT + host surfaces; not a scaling term).

## Correctness (stress suite)

Rapid A→B→A→B exact lane sequence; streaming surface keeps its text
across a workbench round-trip; pending approval card rides its own
session snapshot; DM capsule appears/clears with the lane settle.
Suite: `apps/desktop/test/session-switch-stress.test.tsx` (8/8).
