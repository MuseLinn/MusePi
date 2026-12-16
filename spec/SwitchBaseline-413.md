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
   variance, so no larger gain is claimed. Per-face Profiler split
   (temporary nested Profilers, reverted after measuring): island
   deck 1ms / 11 commits, SessionComposer 56ms / 20 commits, against
   ChatView total actual 614ms / 17 commits — the host faces are not
   the hotspot; the remainder is ChatView's own render body plus
   engine layout/paint (wall 1824ms vs actual 614ms in that run).
   Long-task split (PerformanceObserver in the cold probe): first
   mount wall 3398ms = 8 long tasks totalling 1941ms (max single
   task 921ms, render actual 741ms) + ~1.4s of yields/waits between
   tasks. The user-visible freeze is the big synchronous
   render+layout task, not derivation or scanning; no single
   forced-layout call was isolated as safe to remove. Rect-read
   attribution (patched getBoundingClientRect during first mount):
   574 calls, only 4 over 2ms (~102ms total) — forced synchronous
   layouts are not the long-task driver; the big task is first-render
   DOM/style/layout of the subtree itself.
4. session.open daemon face: re-measured (#W417 tail,
   `scripts/bench-session-open.ts`). The GUI open is
   `session.resume` → `host.snapshot({ tailEntries: 200 })` →
   `ViewStore.loadTail`, which string-scans the persisted blob and
   parses only the retained tail. Store-layer medians: loadTail(200)
   7.8ms @8k entries / 34.6ms @42k; whole-blob load() 9.7ms / 32.3ms;
   heavy tool-output entries (9.1MB blob @8k): loadTail 31.2ms vs
   load() 25.2ms. The #W378 figure (34.8ms) matches the @42k
   whole-blob cost; the tail path's win is downstream (200 entries
   folded/shipped), not store-layer parse time, and no cliff was
   found between scan and native parse at these sizes. End-to-end
   (`scripts/bench-session-resume.ts`, real daemon over WS,
   pre-seeded ViewStore): `session.resume` median 11.9–13.3ms @8001
   entries, 41.1–47.0ms @42000 across two runs — i.e. the store cost
   above plus ~4–12ms of fold/serialize/socket. The given 34.8ms
   sits inside today's @42k end-to-end band.
5. Narrow-viewport media-query drawer layout: mini-surface state
   machine covered by stress tests; true 390px CSS drawer layout
   remains probe-frame evidence only.

## Re-verified on `fd5296ace` (#W417 tail)

- `bun scripts/bench-session-derive.ts`: 8001-entry derive median
  6.18ms, collectTurnReviews 5.29ms (same order as the quoted 10.6ms
  snapshot; no regression).
- `bun scripts/verify-tla.ts` (jar from main workspace
  `.kimi-tmp/tla/tla2tools.jar`): 16/16 cases matched, including
  LaneSwitch Safe pass and Unsafe `StableMatches` counterexample.
- Scroll on switch is land-on-latest by design, not restore:
  `initialFollowing()` (scroll-anchor.ts) + the sessionKey effect in
  Transcript.tsx pin the tail on every session switch, with a 1.25s
  open-grace re-pin. Per-session scroll memory does not exist and is
  not a gap against the baseline; the seq probe frames show the
  latest answer landed in all three lanes.
- Real Electron window (#W417 tail, isolated profile/daemon on
  :9351/:9361, sessions seeded via real `session.create` + file/store
  backing): click-to-stable-text — first small-session open
  (incl. first ChatView mount) 1054ms / 1236ms across two boots,
  8001-entry cold open 782ms / 850ms (6 long tasks totalling 1049ms
  around the first boot's switch, max 335ms), warm re-opens 326ms
  (small) / 713ms (8001). Bot lane entry: 439ms to lane=bot with an
  empty transcript; with a correctly seeded 8001-entry bot session
  (#W419 follow-up, file prefix preserved + store rows): 303ms to
  lane=bot, 1011ms to tail content in the column DOM. Stable
  detected by tail text in the chat column DOM at 25ms poll.
  Frames: `.tmp-verify/session-switch/session-switch-electron-*.png`,
  `.tmp-verify/botlane419/bot-entry-content-light.png`.
- Group lane + sidebar grouping (#W421, isolated Electron :9353/:9363,
  group seeded via real `group.upsert` + `session.create{groupId}` +
  file/store content): entry to the 8001-entry group session —
  1176ms to lane=group / 1177ms content via the Bots panel (pre-fix),
  1005ms / 1006ms post-fix; via the workbench list row 1157ms to
  content, landing correctly in the group lane. Sidebar grouping
  finding: `session.tree` filters bot-owned rows at the source
  (session-service.ts, "belongs to the bot lane alone") but did NOT
  filter group-owned rows, so the group session appeared in the
  workbench sidebar's recent bucket while a bot session with
  workspace == project dir was correctly absent. Fixed by excluding
  group-owned rows at the same source filter; post-fix the wb list
  shows only coding sessions and Bots-panel entry still lands group
  at ~1.0s. Frames: `.tmp-verify/group421/`.
